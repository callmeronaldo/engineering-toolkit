# C/C++ Shell 检索与批量修改速查

默认使用只读命令定位文件和候选调用点。文本匹配不能证明宏展开、重载选择、模板实例化或嵌套语法的实际语义。

## 工具与范围

文本任务先组合现有命令，不先编写一次性 Python 脚本。示例使用 Bash 和 GNU 工具。执行 `rg -P` 前确认支持 PCRE2。

| 任务 | 优先工具 |
| --- | --- |
| 文本检索与调用点定位 | `rg` |
| 按时间、大小或类型筛选文件 | `find` |
| 按行转换与简单替换 | `sed` |
| 分组、求和与状态处理 | `awk` |
| 去重与频次统计 | `sort`、`uniq` |
| 按空字符分隔文件名传参 | `xargs -0` |
| 带上下文条件的替换 | `perl` |
| 语义分析与重构 | `clangd`、`clang-query`、`clang-tidy` 或编译器 |

先在目标目录设置文件过滤条件。只读示例共用同一 Bash 会话中的 `cpp` 数组。默认遵循 `rg` 的隐藏文件和忽略规则。若标准输入来自管道，检索目录时须显式传入路径 `.`，否则 `rg` 可能读取管道内容。

```bash
cpp=(-g '*.{c,cc,cpp,cxx,h,hh,hpp,hxx}')

# 列出文件
rg --files "${cpp[@]}"

# 排除构建与第三方目录
rg --files "${cpp[@]}" -g '!build/**' -g '!third_party/**'

# 查找空文件和大文件。find 不沿用 rg 的忽略规则
find . -type f \( -name '*.cpp' -o -name '*.h' \) -empty
find . -type f \( -name '*.cpp' -o -name '*.h' \) -size +1M -print
```

## 代码检索

```bash
# 显示文件、行号和上下文，或只列出匹配文件
rg -n -C 2 'pattern' "${cpp[@]}"
rg -l 'pattern' "${cpp[@]}"

# 匹配完整标识符，避免命中长名称的一部分
rg -n '\bold_name\b' "${cpp[@]}"

# 查找函数声明、定义或调用的候选位置
rg -n '\bcreate_executor\s*\(' "${cpp[@]}"

# 查找待办标记和裸 new/delete
rg -n '\b(TODO|FIXME|XXX)\b' "${cpp[@]}"
rg -n '\b(new|delete)\b' -g '*.{cc,cpp,cxx,h,hh,hpp,hxx}'
```

## 头文件引用

仅统计匹配到的 `#include` 文本。以下命令不解析条件编译、宏或传递依赖。

```bash
inc='#include\s*[<"][^>"]+[>"]'

# 提取头文件名并去重
rg --no-filename -o "$inc" "${cpp[@]}" |
    sed -E 's/^#include\s*[<"]|[>"]$//g' | sort -u

# 按出现次数排序
rg --no-filename -o "$inc" "${cpp[@]}" |
    sed -E 's/^#include\s*[<"]|[>"]$//g' | sort | uniq -c | sort -rn

# 查找直接引用指定头文件的位置
rg -n '#include\s*[<"]path/to/header\.h[>"]' "${cpp[@]}"

# 检查单个文件中的重复引用
rg -o "$inc" source.cpp | sort | uniq -d

# 查找仅出现一次的引用文本，不按文件去重
rg --no-filename -o "$inc" "${cpp[@]}" | sort | uniq -c | awk '$1 == 1'
```

## 符号提取

以下结果用于初步盘点。判定定义、调用关系或类型时须核对完整源码。

```bash
# 类和结构体名称
rg --no-filename -o -P \
    '^(?![^\n]*\benum\s+class\b)[^\n]*\b(?:class|struct)\s+\K[A-Za-z_]\w*' \
    -g '*.{h,hh,hpp,hxx}' | sort -u

# 枚举名称
rg --no-filename -o -P '\benum(?:\s+class)?\s+\K[A-Za-z_]\w*' "${cpp[@]}" | sort -u

# 宏名称
rg --no-filename -o -P '^\s*#\s*define\s+\K[A-Za-z_]\w*' "${cpp[@]}" | sort -u

# 命名空间名称
rg --no-filename -o -P '\bnamespace\s+\K[A-Za-z_]\w*' "${cpp[@]}" | sort -u

# 形如 Class::function 的符号
rg --no-filename -o -P '\b[A-Za-z_]\w*::[A-Za-z_]\w*(?=\s*\()' \
    -g '*.{cc,cpp,cxx}' | sort -u
```

## 统计与聚合

```bash
# 按扩展名统计文件数
rg --files "${cpp[@]}" |
    awk -F. 'NF > 1 {count[$NF]++} END {for (ext in count) print count[ext], ext}' |
    sort -rn

# 各文件的匹配行数与总行数，同一行多次命中只计一次
rg -c 'pattern' "${cpp[@]}"
rg -c 'pattern' "${cpp[@]}" | awk -F: '{sum += $NF} END {print sum+0}'

# 各目录的文件数，根目录以 . 表示
rg --files "${cpp[@]}" |
    sed -E 's|^[^/]+$|.|; s|/[^/]*$||' | sort | uniq -c | sort -rn

# 近似代码行数，排除空行和纯 // 注释行
rg "${cpp[@]}" -v '^\s*(//.*)?$' | wc -l

# 各命名空间出现次数
rg --no-filename -o -P '\bnamespace\s+\K[A-Za-z_]\w*' "${cpp[@]}" |
    sort | uniq -c | sort -rn
```

批量传递文件名时，使用空字符（NUL）分隔，避免空格导致路径被拆分。不要依赖命令替换。

```bash
rg --files -0 "${cpp[@]}" | xargs -0 -r wc -l -- | sort -rn | head -20
```

## Git 变更范围

以下命令在仓库根目录运行。`git diff` 默认比较工作区与索引，不含已暂存和未跟踪文件。仅查看暂存区时加 `--cached`。

```bash
# 列出未暂存改动，排除删除项
git diff --name-only --diff-filter=ACMR -- \
    '*.c' '*.cc' '*.cpp' '*.cxx' '*.h' '*.hh' '*.hpp' '*.hxx'

# 从共同祖先到 HEAD 的改动，按需替换目标分支 origin/main
git diff --name-only --diff-filter=ACMR origin/main...HEAD -- \
    '*.c' '*.cc' '*.cpp' '*.cxx' '*.h' '*.hh' '*.hpp' '*.hxx'

# 只在有未暂存改动的 .cpp 和 .h 文件中检索
git diff --name-only -z --diff-filter=ACMR -- '*.cpp' '*.h' |
    xargs -0 -r rg -n 'pattern' --

# 检查差异中的空白问题，搜索文件中的冲突标记
git diff --check
rg -n '^(<<<<<<<|=======|>>>>>>>)' "${cpp[@]}"
```

## 批量修改

**替换命令会直接改写文件。** 仅在已获修改授权、模式明确且能完整预览时使用。小范围或结构敏感的修改使用精确编辑工具。不要对整个仓库盲目替换。

### 1. 定位并预览

切换到允许修改的目录。按任务选择下列模式，核对全部命中，包括注释与字符串。同名符号不一定指向同一对象。

```bash
rg -n '\bold_name\b' -g '*.{c,cc,cpp,cxx,h,hh,hpp,hxx}' .
rg -n '\bold_name\s*\(' -g '*.{c,cc,cpp,cxx,h,hh,hpp,hxx}' .
rg -n '[ \t]+$' -g '*.{c,cc,cpp,cxx,h,hh,hpp,hxx}' .
```

### 2. 只执行与预览对应的一项

替换完整标识符：

```bash
rg -l -0 '\bold_name\b' -g '*.{c,cc,cpp,cxx,h,hh,hpp,hxx}' . |
    xargs -0 -r sed -i -E 's/\<old_name\>/new_name/g' --
```

仅替换同一行中后接左括号的标识符：

```bash
rg -l -0 '\bold_name\s*\(' -g '*.{c,cc,cpp,cxx,h,hh,hpp,hxx}' . |
    xargs -0 -r perl -pi -e 's/\bold_name(?=\s*\()/new_name/g' --
```

仅删除行尾空格和制表符：

```bash
rg -l -0 '[ \t]+$' -g '*.{c,cc,cpp,cxx,h,hh,hpp,hxx}' . |
    xargs -0 -r sed -i -E 's/[ \t]+$//' --
```

### 3. 核对结果

重跑对应的预览命令。`rg` 退出码 `1` 表示无匹配，`2` 表示出错。检查实际差异，未跟踪文件须单独核对。

```bash
git status --short
git diff --check
git diff --stat
git diff -- '*.c' '*.cc' '*.cpp' '*.cxx' '*.h' '*.hh' '*.hpp' '*.hxx'
```
