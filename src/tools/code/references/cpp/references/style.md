# C++ 代码风格

以下风格是没有适用项目约定时的个人默认值，不是所有项目的统一规范。项目特例由项目适配提供，不扩展为通用规则。

## 1. 适用顺序与修改边界

遇到冲突时，按以下优先级取舍：

1. 正确性、接口兼容、资源安全、线程安全和实际编译标准。
2. 用户当前任务的明确要求。
3. 目标项目的明确规范及相关代码的既有风格。
4. 本文默认值及清晰、简单的写法。

修改前读取仓库适用的编码、构建和接口规则。核对目标平台、语言标准、受影响接口及调用点。新增函数、类型、字段、参数或第三方能力前，先查找等价实现。仅在现有契约不匹配时新增实现。

| 场景 | 必须保留或核实的约束 |
| --- | --- |
| 局部修改 | 只改任务所需内容，不重排、重命名或重写无关代码 |
| 兼容性 | 接口、二进制接口（ABI）、序列化格式和构建环境 |
| 重构 | 求值顺序、短路、副作用、错误返回和清理顺序 |
| 协议解析 | 按明确契约处理，不推测别名、默认值或兼容分支 |
| 外部输入 | 校验不可信输入、安全边界和已有版本兼容要求 |
| 性能优化 | 先明确不变量，再核对错误、求值、锁、生命周期和外部可见状态 |

行为变化必须有明确的任务依据。应用审查建议前，核对完整函数、调用方、触发条件和平台接口。没有根因、契约或复现证据时，不凭局部片段改变行为。

区分功能错误和风格偏好。代码合法且没有缺陷，不是拒绝明确偏好的理由。偏好与契约冲突时，说明冲突并保留正确性约束。

## 2. 命名与接口

### 名称与作用域

名称利用类型、作用域和上下文表达含义。已有上下文明确导出业务时，不重复使用 `export_arguments` 或 `execute_report_export` 等名称。

```cpp
Export_Arguments args;
Export_Result res;
return prepare(args) && execute(args, res) && commit(res);
```

小作用域优先使用 `db`、`op`、`ver`、`req`、`res`、`cmd`、`err` 等自然缩写。多个同类对象用 `source`、`target`、`full_res` 等角色区分，不用 `r1`、`r2`。简短嵌套循环默认使用 `i`、`j`、`k`。

类名和命名空间已表达的含义不再重复。例如，优先使用 `Export_Job::prepare()` 和 `reports::csv::Export_Scheduler`。不为去除前缀更改 C 导出符号、ABI、环境变量或协议名称。

### 类型与标识符

新增文件沿用项目命名和构建约定。默认头文件用 `.h` 或 `.hpp`，C++ 实现用 `.cpp`，C 实现用 `.c`。不为风格重命名已有文件。

| 对象 | 规则 | 示例 |
| --- | --- | --- |
| 类型 | 单词首字母大写，下划线分词 | `Export_Job`、`Export_Arguments` |
| 固定缩写 | 保持大写 | `HTTP_Server`、`URL_Parser`、`CSV_Export_Job` |
| 模板类型参数 | 全大写 | `KEY`、`VALUE` |
| 函数、参数、变量 | 全小写，下划线分词 | `retry_count` |
| 类成员变量 | 以下划线结尾 | `jobs_`、`retry_count_` |
| 宏和具名常量 | 全大写，下划线分词 | `DEFAULT_STREAM_COUNT` |
| 布尔函数 | 直接表达判断 | `valid()`、`enabled()`、`user_exists()` |

只承载数据的 `struct` 可用无后缀的公开字段，由构造函数初始化。需要其他成员行为、封装或维护不变量时优先用 `class`。不为此删除已有行为或破坏 ABI。

新增类型别名优先用 C++11 的 `using Name = Type;`。不机械改写已有 `typedef`，也不为缩短一次类型名创建别名。仅服务于一个所有者的辅助类型可嵌套在所属类中，避免在命名空间中使用 `Param`、`Access` 等泛称。

默认使用 `enum class`。枚举值全大写，不重复类型名，末项保留逗号：

```cpp
enum class Export_Type {
    FULL,
    DIFF,
    LOG,
};
```

枚举与字符串转换使用 `<type>_to_string` 和 `<type>_from_string`。优先复用已有转换接口，不为统一命名修改稳定接口。

含义明确、仅局部使用一次的字面量可直接保留。重复值、稳定协议值或重要领域值应命名，优先复用公共常量。不为每个 JSON 字段创建常量或独立命名空间。局部不变量即使用 `const`，仍按小写变量命名。

### 接口与状态

- **新增状态**：字段、参数、标志或缓存须表达独立且必要的信息。可可靠推导的值在使用点计算，不长期保存两份状态。原样透传的参数优先考虑由实际使用者获取，不为假设需求扩展接口。
- **布尔实参**：调用点的 `true` 或 `false` 含义不明时，用具名枚举、选项对象或语义明确的包装接口。私有小函数中含义清楚的单个布尔参数可保留。不为可读性直接修改稳定 ABI 或协议签名。
- **删除接口**：删除函数、字段或公开符号前，全树核查调用点、生成代码、插件与注册入口。补查测试、平台条件和 ABI。没有普通文本引用不能证明可删除。

单次使用且清晰的表达式可直接返回或传参。局部变量用于命名业务概念、避免重复计算或副作用、控制生命周期以及处理错误。

循环不变量和生命周期内稳定的查询结果可在合适边界获取一次。值依赖循环状态、操作有副作用或复用后需要重置时，不得外提。

```cpp
const auto fingerprint = calculate_fingerprint(config);
for (const auto& entry : entries) {
    append(entry, fingerprint);
}
```

## 3. 排版与依赖

### 缩进与花括号

缩进使用 4 个空格，续行也用空格，不用制表符。每行尽量不超过 80 个半角字符。不要机械拆分清晰的短语句。

| 对象 | 排版规则 |
| --- | --- |
| 类、结构体、函数 | 左花括号单独一行 |
| 控制语句 | 左花括号放在条件行末，`else` 紧随前一块的右花括号 |
| `if`、`for`、`while` | 关键字与 `(` 间留一个空格，括号内侧不加空格 |
| 简单 `if` 或 `else` 分支 | 条件单行且分支仅有一条简单语句时省略花括号 |
| 复杂分支 | 多行条件、多语句、局部变量、嵌套控制或资源处理均保留花括号 |
| `for` 循环 | 即使只有一条语句也保留花括号 |

```cpp
class Export_Job
{
public:
    bool run();
};

bool Export_Job::run()
{
    if (!valid())
        return false;

    if (!prepare()) {
        cleanup();
        return false;
    }

    return execute();
}
```

### 头文件与命名空间

`#include` 依次按对应头文件、项目、第三方、标准库或操作系统分区。区间空一行。区内有依赖时从高层到低层排列，否则按字母排序。项目内优先同子项目头文件，再列跨模块头文件。

```cpp
#include "csv_export_job.h"

#include "export_executor.h"
#include "models/database/database_manager.h"

#include <ace/ACE.h>
#include <boost/algorithm/string.hpp>

#include <algorithm>
#include <memory>
```

配套 `.inl` 紧随对应头文件，保留条件编译保护。仅保留直接需要的依赖，头文件须自给自足。直接包含提供所需声明的头文件，不依赖传递包含。注册、副作用、平台宏和预编译头按项目契约保留，不依据文本搜索直接删除。

头文件不新增全局 `using namespace`，使用完整限定名。`.cpp` 中广泛使用同一命名空间且无冲突时可用 `using namespace std;`。只用少量名称或存在冲突时用具体 `using` 声明。

### 类与构造函数

访问限定符与类声明对齐。成员缩进 4 个空格。成员函数在数据成员前，两组之间空一行。继承和初始化列表的行内冒号前不加空格，后加一个空格。

```cpp
class Export_Job: public Job
{
public:
    Export_Job();
    explicit Export_Job(int retries);

    void run();

private:
    int retries_;
};
```

初始化顺序与成员声明顺序一致。按以下条件选择排版，类内声明或定义整体随作用域缩进。

| 情况 | 排版规则 |
| --- | --- |
| 签名与初始化列表能清晰放在一行 | 保持单行 |
| 冒号留在签名行，初始化成员换行 | 每个成员独占一行，缩进 **4 个空格** |
| 构造函数声明或定义的参数过长 | 全部参数逐行缩进 **8 个空格**，不与首个参数对齐 |
| 长限定名在 `::` 后换行 | 函数名缩进 4 个空格，参数和初始化成员仍以限定名起始行为基准 |

```cpp
Export_Job::Export_Job(int retries): retries_(retries)
{
}

Export_Scheduler::Export_Scheduler(const Export_Config& config):
    config_(config),
    state_(Job_State::READY)
{
}

Really_Really_Long_Class::
    Really_Really_Long_Class(
        int first_parameter,
        int second_parameter):
    first_(first_parameter),
    second_(second_parameter)
{
}
```

也可将 `::` 与初始化列表的 `:` 同时移到各自的下一行。此时冒号位于第 5 列，后续成员与首个成员对齐：

```cpp
Really_Really_Long_Class
    ::Really_Really_Long_Class(
        int first_parameter,
        int second_parameter)
    : first_(first_parameter),
      second_(second_parameter)
{
}
```

### 函数参数换行

普通函数声明、定义和调用按以下顺序判断。构造调用也适用，构造函数声明和定义按上一节处理。

1. 80 列内可以写完时保持单行。
2. 首行能容纳函数名和首个参数时，后续参数与首个参数对齐。嵌套调用按内层函数的参数对齐。
3. 首个参数也放不下时，所有参数换行并缩进 8 个空格。限定名仍过长时，可将返回类型独立成行。不为行宽改动公共名称或 ABI。

```cpp
bool CSV_Export_Job::prepare(const Object& params,
                               Export_Arguments& args);

bool CSV_Export_Job::prepare_database_arguments(
        const Object& params,
        Export_Arguments& args);

results.push_back(Result(source,
                         target,
                         source_size));
```

调用 `all_of`、`any_of` 等函数时，多行且含多条语句的 lambda 实参使用专门规则：

1. 在调用的 `(` 后换行。每个实参独占一行，相对调用起始行缩进 8 个空格。
2. lambda 函数体再缩进 4 个空格。结束的 `}` 与捕获列表对齐，调用和条件的结束括号紧随其后。
3. 保持算法和返回语义不变。短 lambda 仍按普通调用排版。

```cpp
if (!all_of(
        nodes,
        [&](const Node& i) {
            if (matches(i, name))
                return true;

            report_mismatch(i, name);
            return false;
        })) {
    return false;
}
```

### 表达式与字符串换行

逻辑运算符 `&&`、`||` 和位运算符 `&`、`|` 换行时留在上一行末尾。同层条件对齐，括号内嵌套条件再缩进 4 个空格。保留原括号和求值顺序。

| 表达式 | 续行基准 |
| --- | --- |
| `if` 逻辑条件 | 相对首行缩进 8 个空格，分支体缩进 4 个空格 |
| `return` 逻辑表达式 | 相对首行缩进 4 个空格，不对齐首个条件 |
| 流操作 | 操作符放在下一行并对齐 |
| 三目运算 | `?` 与 `:` 对齐，仅用于简单值选择，不嵌套或隐藏副作用 |

```cpp
if (!object_get(params, "version", version) ||
        !is_valid_version(version)) {
    return false;
}

return object_get(params, "server_instance_name", args.instance) &&
    object_get(params, "server_instance_version", args.version);

args.stream_count = database_size
                        ? calculate_stream_count(database_size)
                        : DEFAULT_STREAM_COUNT;

cout << first
     << second
     << third;
```

长命令和格式字符串按逻辑步骤拆为相邻字面量。续行与首段字面量的起始位置对齐。转义与后续正文易混淆时写成 `"\x1b" "error"`，不插入输出空格。排版后核对最终字节，不改变命令、转义或协议内容。

## 4. 控制流与表达式

无附加行为的顺序步骤可直接短路返回：

```cpp
return prepare() && execute() && commit();
```

需要记录日志、清理、回滚、更新状态或转换错误时才展开分支。用提前返回和 `continue` 减少嵌套。清晰的单个判断不另建临时布尔变量。若合并会隐藏副作用或降低可读性，保留分支。

| 场景 | 选择依据 |
| --- | --- |
| 布尔表达式 | 直接返回，不写 `condition ? true : false` |
| 条件判断 | 指针与布尔值直接判断，枚举、状态码和业务数值显式比较 |
| 数值返回的接口 | 遵循返回值契约，字符串相等写 `strcmp(a, b) == 0` |
| 范围遍历 | 只读元素用 `const auto&`，修改元素用 `auto&` |
| 传统循环 | 仅用于需要下标、迭代器操作或特殊跳转的场景 |
| 标准算法 | 能直接表达完整判断或查找时使用，必须处理返回值 |
| 复杂跳转、逐项错误处理或长 lambda | 优先使用范围 `for` |

批处理按契约选择首次失败即停止、继续处理或聚合错误。不静默跳过失败。接口不支持部分成功时，不把部分结果作为成功返回。

`case` 与 `switch` 对齐，有意贯穿时写明 `// fall through`。值域已校验的有限 `enum class` 应显式穷举，不写兜底 `default`。外部或持久化数据可能含未知值时，保留明确的校验或错误分支。

```cpp
switch (state) {
case Job_State::PREPARED:
    prepare_result();
    // fall through
case Job_State::RUNNING:
    execute();
    break;
}
```

## 5. 类型、常量与所有权

仅在目标标准支持且能改善安全性、所有权表达或可读性时使用现代写法。

### 初始化与类型推导

新数组或聚合对象优先在声明处用 `{}` 或 `{0}` 零初始化。不对含字符串、容器等非平凡成员的对象执行 `memset` 清零。替换已有初始化时，保留二进制布局、填充字节等契约。区分新对象初始化和已有对象重置。

初始化后不再改变的局部变量使用 `const`。需要移交所有权的对象不添加顶层 `const`。右侧已明确类型时可用 `auto`。类型影响业务理解、所有权、指针层级或转换行为时，显式写出类型。

```cpp
const int stream_count = calculate_stream_count(size);
const auto& job = jobs[index];
```

查询返回裸指针时，可用 `auto` 推导指向类型。指针不再赋值时限定指针本身为 `const`。按对象能否修改决定是否再限定指向类型。

```cpp
const auto* const item = find_item(id);
auto* const state = find_state(id);
```

### 资源与容器

按“资源获取即初始化”（RAII）原则管理资源。独占所有权使用 `unique_ptr`，通过标准或项目提供的 `make_unique` 创建。仅在确需共享生命周期时使用 `shared_ptr`。裸指针只表达非拥有关系或兼容 C 接口，不用裸 `new` 隐藏所有权。

直接传构造参数时用 `emplace_back`。已有对象用 `push_back`，不要机械替换。

```cpp
jobs_.emplace_back(config, type);
jobs_.push_back(move(job));
```

## 6. 错误、状态与日志

### 异常与状态提交

当前层能够转换错误、补充上下文、清理或恢复时才捕获异常。公共接口允许传播异常时，不逐层添加 `try/catch`，不吞掉未知异常。布尔返回、错误码、线程入口或 C ABI 等非异常边界按契约转换。

整体成功或失败的解析与加载操作，先写局部候选值，全部校验成功后再提交。明确允许增量更新或部分成功时，按接口契约处理。

```cpp
Config loaded = config;
if (!load_fields(params, loaded) || !loaded.valid())
    return false;
config = move(loaded);
```

### 日志与敏感信息

错误在最了解原因的层级记录一次。上层只有能补充业务上下文时才增加日志。普通成功路径不机械添加开始和结束日志。

日志使用简洁、完整的英文句子。写明失败对象，用逗号连接底层原因：

```cpp
"Failed to stat file '%s', %s.\n"
```

日志、诊断和序列化不得泄露密码、令牌、访问密钥（AK/SK）、私钥或解密后的敏感内容。必须跨边界传递时，遵循现有加密和脱敏契约，不通过临时日志绕过。

## 7. 注释与职责拆分

### 注释

注释说明原因、前提、所有权、副作用或边界条件，不复述代码。清晰的简单函数无需注释。

| 情况 | 要求 |
| --- | --- |
| 公共接口或隐含约束需要说明 | 使用 Doxygen `///` |
| 行内或必要的块注释 | 分别用 `//` 和 `/* ... */` |
| 编码、转义、字符串格式或版本分支不直观 | 给出真实输入、输出和调用示例 |
| 行为变化 | 同步参数、返回值、错误策略和不变量说明 |
| 历史规避措施、事故原因、锁顺序、跨线程生命周期 | 有证据证明约束已消失时才删除相关注释 |

### 职责拆分

按独立职责、复用价值、测试边界或错误处理拆分，不按行数或调用次数决定。

- 只有一处调用、逻辑简单且无独立语义的辅助函数，可考虑内联或局部 lambda。
- 仅在稳定接口、隔离实现、统一错误处理或便于测试时保留薄包装。
- 重复判断、复杂状态转换、并发调度或独立错误处理即使只调用一次，也应按职责拆分。让顶层函数直接表达业务步骤。
- 协议适配、资源管理和业务编排可独立变化时，分离相应类或文件。不为拆分而暴露私有实现到头文件。

## 8. 交付核对

1. 对照变更范围复核接口与行为。重点检查新增状态、资源归属、失败路径和并发约束。
2. 只检查本次改动涉及的命名、依赖、排版、职责和注释。按目标项目规范核对最终差异。
3. 按授权完成受影响目标的构建、测试与格式检查。确认触发输入和反例确实到达预期分支，核对返回值、日志和最终状态。无法验证的部分明确列出。
