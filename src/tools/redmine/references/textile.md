# Redmine / Textile 语法参考摘要

本文件基于 Redmine wiki《Redmine_语法的使用》整理，供工单回复和 Wiki 写作按需参考。

用途：

* 默认不必逐条展开使用
* 当需要复杂排版、表格、图片、锚点、折叠块、wiki 链接等场景时再参考
* 面向 Redmine issue 回复与 wiki 写作

## 1. 字体与强调

### 常用语法

<pre>
*粗体*
_斜体_
_*粗斜体*_
+下划线+
-中划线-
%{color:blue}颜色%
</pre>

### 建议

* `*粗体*`：用于强调重点结论、风险、注意事项
* `@行内代码@`：用于命令、路径、配置项、字段名、错误码、文件名
* `_斜体_`：少量用于引用或轻强调
* `-中划线-`：用于已废弃、已删除、已完成内容
* `%{color:red}文本%`：可用于状态提示，但不要滥用

### 常见颜色

* `red`：故障、阻塞、新问题
* `green`：通过、恢复、完成
* `orange`：警告、处理中
* `yellow`：高亮警告，但较刺眼
* `purple`：严重问题
* `gray`：关闭、禁用
* `#0080FF`：自定义颜色

注意：字体修饰前后通常保持空格更稳妥。

## 2. 标题

<pre>
h1. 一级标题
h2. 二级标题
h3. 三级标题
h4. 四级标题
</pre>

### 建议

* issue 回复通常不要使用 `h1.`
* 长回复使用 `h2.` / `h3.` 即可
* 不要跨级使用标题
* 标题下一行必须空行，否则格式容易混乱
* 标题应简短，不要写成长句

## 3. 列表

### 无序列表

<pre>
* 列表项 1
** 子列表项 1
** 子列表项 2
* 列表项 2
</pre>

### 有序列表

<pre>
# 步骤 1
## 子步骤 1
## 子步骤 2
# 步骤 2
</pre>

### 建议

* 无序列表：用于并列信息、现象、影响范围、结论点
* 有序列表：用于操作步骤、处理流程、排查顺序
* 列表尽量简洁，复杂内容改用标题分节
* 避免在列表内部嵌套过多代码块、引用、图片

## 4. 引用

<pre>
> 引用内容

bq. 引用内容
</pre>

### 建议

* 用于引用原始反馈、外部文档、日志结论
* 适合展示“用户原话”“上游回复”“规范原文”

## 5. 图片

### 外部图片

<pre>
!https://cdn.example.com/image.png!
</pre>

### 附件图片

<pre>
!image.png!
</pre>

### 指定宽度

<pre>
!{width: 100px}https://cdn.example.com/image.png!
</pre>

### 对齐

居左：
<pre>
!image.png!
</pre>

居中：
<pre>
p=. !image.png!
</pre>

居右：
<pre>
p>. !image.png!
</pre>

### 建议

* 仅上传附件不会自动显示，仍需用 `!image.png!` 插入正文
* issue 回复中只有在确有必要时才插图

## 6. 链接

### 外部链接

<pre>
"外链标题":https://example.com
</pre>

### issue 链接

<pre>
#101
##101
</pre>

常见扩展宏示例：

<pre>
#101<code class="issue"></code>
#101<code class="issue tracker"></code>
#101<code class="issue id"></code>
#101<code class="issue tracker id"></code>
#101<code class="issue">自定义标题</code>
</pre>

### wiki 链接 / 锚点

<pre>
[[Redmine 语法的使用]]
[[Redmine 语法的使用#锚点]]
[[#锚点]]
[[Redmine 语法的使用|Redmine 语法]]
</pre>

### 图片链接

<pre>
!image.png!:https://example.invalid/
</pre>

### 建议

* issue 回复中最常用的是外链和 `#12345`
* wiki 场景下可使用 `[[页面]]` 与锚点能力

## 7. 代码与日志

### 行内代码

<pre>
@echo hello@
</pre>

### 无高亮代码块

适用于日志、命令输出、纯文本：

<pre>
<pre>
line 1
line 2
</pre>
</pre>

### 带高亮代码块

适用于 JSON、代码、配置片段：

<pre>
<pre><code class="json">
{
  "name": "demo"
}
</code></pre>
</pre>

### 建议

* issue 回复中，命令和路径用 `@...@`
* 多行日志、执行结果用 `<pre>`
* 结构化配置或代码用 `<code class="语言">`

## 8. 表格

### 基础语法

<pre>
|_.表头|_.表头|
|=.居中|>.居右|
|{color:red}.字体颜色|{background:orange}.背景颜色|
|\2.跨 2 列|
|/2.跨 2 行|hello|
|world|
</pre>

### 说明

* `_.`：表头
* `=.`：居中
* `>.`：居右
* `{color:red}.`：单元格字体颜色
* `{background:orange}.`：单元格背景颜色
* `\n.`：跨 n 列
* `/n.`：跨 n 行

### issue 状态汇总示例

<pre>
|_.Issue|_.Status|
|#101<code class="issue tracker id next-td-state"></code>||
</pre>

### 建议

* 表格适合状态汇总、任务清单、影响范围对比
* issue 回复中建议只用简单表格，避免过于复杂

## 9. 脚注

<pre>
兼容 Ubuntu 16.04/18.04[1]

fn1. 这里是脚注说明。
</pre>

### 建议

* 主要用于 wiki，不常用于 issue 回复
* 脚注通常放在文末

## 10. 目录

<pre>
{{>toc}}
</pre>

### 建议

* 主要用于 wiki 页面
* issue 回复通常不需要目录

## 11. 折叠文本块

<pre>
{{collapse(View details...)
这是一个默认折叠的文本块。
点击后可展开。
}}
</pre>

### 建议

* 适合收纳长日志、补充说明、详细排查过程
* 复杂 issue 回复或 wiki 页面中可使用

## 12. 关联问题说明

Redmine 相关 issue 常见关系：

* `Related to`：仅添加关联链接
* `Is duplicate of / Has duplicate`：重复问题关系
* `Blocks / Blocked by`：阻挡关系，影响 issue 关闭
* `Precedes / Follows`：前后顺序关系，影响开始时间/计划时间
* `Copied to / Copied from`：复制关系

### 经验提示

* “重复/与其重复”控制的是“是否一并关闭”
* “阻挡/被阻挡”控制的是“能否关闭”
* “优先于/跟随于”用于计划排程依赖

## 13. 面向 issue 回复的推荐子集

如果只是写 Redmine issue 回复，优先只使用以下语法：

* `h2.` / `h3.`
* `*粗体*`
* `@行内代码@`
* `* 无序列表`
* `# 有序列表`
* `bq. 引用`
* `<pre>...</pre>`
* `"标题":URL`
* `#12345`
* 简单表格

以上已经足够覆盖绝大多数工程沟通场景。