const string = {type:'string',minLength:1};
const enumeration = (...values) => ({type:'string',enum:values});
const nullable = schema => ({anyOf:[schema,{type:'null'}]});
const array = (items, options={}) => ({type:'array',items,...options});
const object = properties => ({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const validity = enumeration('reasonable','partly-reasonable','unreasonable','outdated','uncertain');
const resolution = enumeration('satisfied','partial','unsatisfied','not-applicable','uncertain');
export const reviewSchema = object({
  coverage:enumeration('complete','incomplete'),
  comments:array(object({noteId:{type:'integer',minimum:1},relevance:enumeration('related','reference-only','uncertain'),validity:nullable(validity),resolution:nullable(resolution),evidence:array(string,{minItems:1})})),
  findings:array(object({severity:enumeration('high','medium','low'),path:string,line:nullable({type:'integer',minimum:1}),trigger:string,impact:string,evidence:array(string,{minItems:1}),fixDirection:string})),
  uncertainties:array(object({evidenceGap:string,consequence:string})),
  notes:array(string),checkedChanges:array(string),limitations:array(string),
});

// Check the small schema subset again at the extension boundary; a completion receipt is not a review verdict.
function conforms(value,schema) {
  if(schema.anyOf) return schema.anyOf.some(item=>conforms(value,item));
  if(schema.type==='null') return value===null;
  if(schema.type==='string') return typeof value==='string' && !!value.trim() && (!schema.enum || schema.enum.includes(value));
  if(schema.type==='integer') return Number.isSafeInteger(value) && value>=schema.minimum;
  if(schema.type==='array') return Array.isArray(value) && (!schema.minItems || value.length>=schema.minItems) && value.every(item=>conforms(item,schema.items));
  if(schema.type==='object') return value!==null && typeof value==='object' && !Array.isArray(value) && Object.keys(value).length===schema.required.length && schema.required.every(key=>Object.hasOwn(value,key)&&conforms(value[key],schema.properties[key]));
  return false;
}
function covered(values, expected) {
  const seen=new Set(values); return seen.size===values.length && seen.size===expected.size && [...seen].every(value=>expected.has(value));
}

function sanitizeError(text,limit=240) {
  if(typeof text!=='string') return '';
  const value=text.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g,' ').replace(/\s+/g,' ').trim();
  return value.length>limit?value.slice(0,limit)+'…':value;
}

export function evaluateReview(response,data,range,focus,omissions) {
  const value=response.result?.value;
  if(response.status!=='completed' || response.result?.kind!=='structured' || !conforms(value,reviewSchema)) {
    const detail=response.status==='completed'?'':sanitizeError(response.error);
    const reason=response.status==='completed'?'Invalid structured review result':detail?`Reviewer status: ${response.status}（${detail}）`:`Reviewer status: ${response.status}`;
    return {incomplete:true,needsWork:false,reason,value:null};
  }
  const expected=new Set(data.comments.filter(note=>note.system!==true || focus.includes(note.id)).map(note=>note.id));
  const completeComments=covered(value.comments.map(item=>item.noteId),expected);
  const completeChanges=covered(value.checkedChanges,new Set(range.changes.map(item=>item.id)));
  // Unknown, duplicate and missing IDs all prevent an apparently clean report.
  const reasons=[];
  if(value.coverage!=='complete') reasons.push('覆盖标记不完整');
  if(!completeComments) reasons.push('评论覆盖不完整或 ID 不一致');
  if(!completeChanges) reasons.push('变更覆盖不完整或 ID 不一致');
  if(omissions.some(item=>item.changed)) reasons.push('有无法完整分析的变更文件');
  if(value.uncertainties.length) reasons.push('存在待确认风险');
  let needsWork=value.findings.length>0;
  const commentIssues=new Set();
  for(const item of value.comments) {
    if(item.relevance==='reference-only') { if(item.validity!==null||item.resolution!==null) commentIssues.add('评论状态组合不一致'); continue; }
    if(item.relevance==='uncertain'||!item.validity||!item.resolution||item.validity==='uncertain'||item.resolution==='uncertain') { commentIssues.add('评论结论待确认'); continue; }
    if(['reasonable','partly-reasonable'].includes(item.validity)) {
      if(item.resolution==='partial'||item.resolution==='unsatisfied') needsWork=true;
      else if(item.resolution!=='satisfied') commentIssues.add('评论状态组合不一致');
    } else if(item.resolution!=='not-applicable') commentIssues.add('评论状态组合不一致');
  }
  if(value.findings.some(item=>!item.evidence.length)) commentIssues.add('发现缺少依据');
  reasons.push(...commentIssues);
  return {incomplete:reasons.length>0,needsWork,value,reason:reasons.join('；')};
}

function clean(text) { return String(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g,''); }
export function renderReview(data,range,response,result,stale,historical,omissions) {
  const status=[stale?'结论已过时':'',result.incomplete?'审核未完成':'',result.needsWork?'需要处理':''].filter(Boolean).join(' / ')||'未发现可确认的问题';
  const lines=[data.mr?'# MR 修复独立审核':'# 本地独立审核',`**${status}**`,`BASE: ${range.base}`,`TARGET: ${range.target}`];
  if(data.mr) lines.push(`MR: ${data.mr.web_url}`,`MR head: ${data.snapshot.head_sha}`,`评论采集: ${data.finished_at}（未重新查询）`,`评论总数: ${data.comments.length}`);
  else lines.push('本地审核模式：未采集 MR 评论，不评价 MR 评论满足程度。',`本地提交数: ${data.commits?.length??0}`);
  lines.push(`变更单元: ${range.changes.length}`,`Reviewer: ${response.model??'unknown'}；run: ${response.runId??'unknown'}`);
  const usage=response.usage;
  if(usage&&[usage.input,usage.output,usage.cacheRead,usage.cacheWrite,usage.toolCalls,usage.durationMs].every(n=>Number.isFinite(n)&&n>=0)) {
    lines.push(`用量: 输入 ${usage.input} / 输出 ${usage.output} tokens；缓存读取 ${usage.cacheRead} / 写入 ${usage.cacheWrite}；工具调用 ${usage.toolCalls}；Reviewer 耗时 ${Math.round(usage.durationMs/1000)}s`);
  }
  if(historical) lines.push('仅适用于指定历史提交，不代表当前 HEAD。');
  if(result.reason) lines.push(result.reason);
  const value=result.value;
  if(value) {
    if(data.mr) {
      lines.push('', '## 相关评论');
      for(const item of value.comments.filter(item=>item.relevance!=='reference-only')) lines.push(`- #${item.noteId}: ${item.relevance} / ${item.validity??'unknown'} / ${item.resolution??'unknown'} — ${item.evidence.join('；')}`);
      lines.push(`仅参考评论: ${value.comments.filter(item=>item.relevance==='reference-only').length} 项`);
    }
    lines.push(`已检查变更: ${value.checkedChanges.length}/${range.changes.length}`,'','## 发现');
    for(const item of value.findings) lines.push(`- [${item.severity}] ${item.path}${item.line?':'+item.line:''}: ${item.impact}`,`  触发条件: ${item.trigger}`,`  依据: ${item.evidence.join('；')}`,`  修复方向: ${item.fixDirection}`);
    for(const item of value.uncertainties) lines.push(`- 待确认: ${item.evidenceGap} — ${item.consequence}`);
    for(const item of value.notes) lines.push(`- 备注: ${item}`);
    lines.push('', '## 限制',...value.limitations.map(item=>`- ${item}`));
  }
  if(omissions.length) lines.push(`- 快照限制：${omissions.length} 项链接、子模块、超大文件或不支持的变更内容，其中 ${omissions.filter(item=>item.changed).length} 项直接影响变更范围。`);
  lines.push('- 未运行构建或测试；结论仅为独立模型审查意见，需要用户或主 Agent 核实。','- 未修改、提交、推送或发布评论。');
  return clean(lines.join('\n'));
}
