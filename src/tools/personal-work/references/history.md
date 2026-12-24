# 全历史个人研发活动采集

适用于长期经验沉淀、单来源分片和兼容流程，不替代原有 timesheet / summary。archive 可用时完整多来源归档优先使用 `toolkit skill archive` 的统一入口；archive 不可用或只需单来源分片时使用本文的逐来源导出与独立索引流程。先确定授权项目、身份、会话和输出目录；不得用近期时间窗口或 LLM 筛选历史。所有动作默认只采集结构化元数据，明确批准后设置 includeText；凭据检测是启发式，不等于可外发。对内部文本只使用公司批准的模型和存储。不要把数据存放或提交到本仓库。

## 1. 确定性采集

每次使用一个新的绝对输出文件路径（父目录已存在、位于 toolkit 工作树之外）。配置文件须由操作者审核；动作属于 local-write，按原 CLI 契约预览与确认。示例输入包含 config（JSON 配置文件路径）和 output（新文件路径）。Redmine 另需 resource: "activity-archive"，通过 toolkit run redmine create --input request.json 执行；其他动作名称不变。先通过 info 查看动作契约，使用同一 toolkit 状态。

- Redmine：toolkit info redmine create.activity-archive。配置 instance（稳定匿名实例标识）、projectIds、userIds、includeText。枚举授权项目全部状态的工单、本人历史经办和 Journal、工时；不限制日期，复用 Redmine GET client。项目须显式允许枚举工单及 Journal，不得无差别扫描组织。只保存本人相关工单、本人非私密 Journal 与涉及本人的非私密转派记录。默认元数据模式仍保留转派的 old_assignee_id、new_assignee_id，不依赖正文授权；其他变更值与评论仍按 includeText 处理。
- GitLab：toolkit info gitlab history-export。配置 instance、host（明确 glab 主机名）、projectIds、userIds、authorEmails、includeText。通过现有 glab 认证执行 GET，逐页取全状态 MR、Issue、Discussion 及可见 refs 的 commits，按明确身份保留活动。author email 只提供归属候选，不能证明独立贡献。已删除 refs、权限缺失、历史事件保留限制无法恢复；暂不收集完整 diff 或 Events。
- Pi：toolkit info personal-work pi-history-export。配置 instance、roots（明确授权会话根目录）、projectRoots（工作目录白名单，绝对路径）、includeText、includeToolText（默认 false）。递归解析 JSONL，保存 Session/Entry/parentId 及全部可解析分支，保留未知时间，不按修改时间筛选。工具参数与非文本内容不复制；工具结果文本须单独批准。
- DingTalk：由本机独立采集器负责授权范围、读取、解析、脱敏及持久化；Toolkit 不提供钉钉采集动作，也不解析客户端或原始导出格式。本机采集器生成符合[统一活动归档契约](activity-archive.md)的标准 JSONL；使用通用 history-index 进行校验与合并。

退出码、终态和去重规则与统一归档入口相同：完整结束退出 0；写出有效 manifest 但 `complete: false` 时为 partial，退出 2，不因此重试同一输出路径；配置或致命失败非零且不产生有效终态。各来源可按项目或根目录分片，覆盖全部批准范围，时间不是筛选依据。采集动作只输出计数、状态和文件路径，范围、限制与失败详情保留在私有 manifest；JSONL 结构遵循[统一活动归档契约](activity-archive.md)。中断时未写 manifest 的文件视为不完整，保留作排查，使用新输出路径重新执行对应分片。当前不自动续跑分页或增量同步，不覆盖历史快照。

## 2. 统一索引

单来源重建索引使用 toolkit info personal-work history-index（统一入口会自动生成 index.jsonl）；配置 instance、archives（绝对 JSONL 路径列表）。检查每个记录的稳定 ID 和 revision，按 ID + revision 精确去重，保留不同版本。结构、校验和、来源、数量或授权会话范围不一致时排除整份源归档（保留原文件），结果明确失败；若归档有效但 manifest 报告部分覆盖，则保留其有效记录，索引仍标记不完整。索引 manifest 保存各有效源的原始范围与覆盖报告，索引结果不能替代原始归档作为下一次输入。

每行含 source/source_instance_id/entity_type/entity_id、activity_id/revision、project_ref、actor_id、occurred_at、refs、payload、omissions。manifest 含范围、记录数、失败和限制；complete 仅代表本次声明范围内的采集步骤无已知失败，不证明服务器所有历史仍可访问。不同源同一活动只作关联，不删除。未分类或未知时间的记录保留。

## 3. LLM 分类与后续发散

本阶段独立于采集与索引，只在覆盖报告经操作者确认、模型和数据得到批准后使用索引。按来源、项目、Issue/MR/会话或稳定 ID 分批，不按近期优先；逐批保留输入 activity_id + revision，验证分类结果逐条覆盖。输出业务板块、项目模块、工作类型、技术主题、个人角色、置信度、依据及未知；未分类单列。工作类型包括研发、适配、缺陷排查、技术支持/POC、重构、性能、测试、调研、工程工具、协作与 AI 辅助。业务板块由真实活动归纳，不强行预设。再用显式引用、任务编号、MR、提交与会话关联工作事项；时间或相似文本只能建立候选关联。AI 提议与实际实施、个人贡献与团队成果分别记录。确定需调查的问题后再读取局部历史 Diff/代码及验证材料。不得自动将内部数据上传个人 Notion 或外部模型；脱敏也须按公司要求审批。
