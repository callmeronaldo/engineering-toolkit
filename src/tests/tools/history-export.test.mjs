import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import http from 'node:http';
import { once } from 'node:events';
import { projectRoot } from '../../cli/main.mjs';
import { record, digest } from '../../core/activity-archive.mjs';
import { source as redmineSource } from '../../tools/redmine/source.mjs';
import { source as gitlabSource } from '../../tools/gitlab/source.mjs';
import { source as piSource } from '../../tools/personal-work/source.mjs';
const exec = promisify(execFile);
const local = path.join(projectRoot,'src/tools/personal-work/scripts/history-export.mjs');
const redmine = path.join(projectRoot,'src/tools/redmine/cli.js');
const gitlab = path.join(projectRoot,'src/tools/gitlab/history-export.mjs');
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'history-export-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const write = (name, obj) => { const file = path.join(dir,name); fs.writeFileSync(file,JSON.stringify(obj)); return file; };
  async function run(script, args, cfg, name, env = {}) {
    const config = write(name+'.config',cfg), output = path.join(dir,name+'.jsonl');
    const result = await exec(process.execPath,[script,...args,'--config',config,'--output',output], {env:{...process.env,...env}}).catch(e=>e);
    const summary = JSON.parse(result.stdout);
    const rows = fs.existsSync(output) ? fs.readFileSync(output,'utf8').trim().split('\n').map(JSON.parse) : [];
    return {summary,rows,output,status: result.code ?? 0,stderr: result.stderr};
  }
  return {dir,run,write};
}
test('Pi traverses old and nested branches, preserves unknown dates, and index deduplicates exact revisions',async t=>{
  const f = fixture(t), root=path.join(f.dir,'sessions'), project=path.join(f.dir,'project');
  fs.mkdirSync(path.join(root,'nested'),{recursive:true});
  const file=path.join(root,'nested','old.jsonl');
  const rows=[{type:'session',id:'session',cwd:project,version:3,timestamp:'2020-01-01T00:00:00Z'},
    {type:'message',id:'a',parentId:null,message:{role:'user',content:[{type:'text',text:'old work'}]}},
    {type:'message',id:'b',parentId:'a',message:{role:'assistant',content:[{type:'text',text:'proposal'}]}},
    {type:'message',id:'c',parentId:'a',message:{role:'user',content:[{type:'text',text:'password=unsafe'}]}},
    {type:'message',parentId:'b',message:{role:'assistant',content:[{type:'text',text:'tail'}]}}];
  fs.writeFileSync(file,rows.map(JSON.stringify).join('\n')+'\n');
  fs.copyFileSync(file,path.join(root,'copy.jsonl'));
  const cfg={instance:'local',roots:[root],projectRoots:[project],includeText:true};
  const one=await f.run(local,['pi'],cfg,'one');
  assert.equal(one.status,0);assert.equal(one.summary.complete,true);assert.equal(one.summary.records,5);
  assert.equal(one.summary.exact_duplicates,5);
  assert.equal(one.rows.find(r=>r.payload?.entry_id==='a').occurred_at,null);
  assert.equal(one.rows.find(r=>r.payload?.entry_id==='c').payload.text,null);
  assert.equal(one.rows.filter(r=>r.payload?.parent_id==='a').length,2);
  const proxy=one.rows.find(r=>r.payload?.entry_id?.startsWith('legacy-'));
  assert(proxy.omissions.includes('id:proxy'));
  const blankRoot=path.join(f.dir,'blank-sessions'); fs.mkdirSync(blankRoot);
  fs.writeFileSync(path.join(blankRoot,'session.jsonl'), rows.map(row=>JSON.stringify(row)).join('\n\n')+'\n');
  const blank=await f.run(local,['pi'],{...cfg,roots:[blankRoot]},'blank');
  assert.equal(blank.status,0);assert.equal(blank.summary.records,5);
  assert.equal(blank.rows.find(r=>r.payload?.entry_id?.startsWith('legacy-')).activity_id,proxy.activity_id);
  const two=await f.run(local,['pi'],cfg,'two');
  const combined=await f.run(local,['index'],{instance:'local',archives:[one.output,two.output]},'combined');
  assert.equal(combined.status,0);assert.equal(combined.summary.complete,true);assert.equal(combined.summary.records,5);
  fs.writeFileSync(path.join(root,'nested','broken.jsonl'),'{bad\n');
  const partial=await f.run(local,['pi'],cfg,'partial');
  assert.equal(partial.status,2);assert.equal(partial.summary.complete,false);
  const mixed=await f.run(local,['index'],{instance:'local',archives:[partial.output]},'mixed');
  assert.equal(mixed.status,2);assert.equal(mixed.summary.complete,false);
  assert.equal(mixed.summary.records,5);
});
test('External DingTalk archives preserve message identity, reply links, unknown times and revisions', async t => {
  const f=fixture(t);
  const message=(conversation,id,text,reply=null)=>record('dingtalk','work','message',JSON.stringify([conversation,id]),{
    project_ref:null,actor_id:'example-user',occurred_at:null,
    refs:reply===null?[]:['dingtalk:message:'+JSON.stringify([conversation,reply])],
    payload:{conversation_id:conversation,message_id:id,message_type:'text',text,reply_to_message_id:reply},omissions:[]});
  const a=message('group:a','1','first'), b=message('group:a','2','reply','1'), c=message('group:b','1','same message id'),
    revision=message('group:a','1','edited');
  function writeArchive(name,rows,options={}) {
    const file=path.join(f.dir,name+'.jsonl');
    const manifest={schema_version:1,kind:'manifest',source:'dingtalk',source_instance_id:'work',
      scope:{conversationIds:['group:a','group:b']},complete:true,records:rows.length,exact_duplicates:0,
      errors:[],limitations:['authorized-conversations-only'],credential_filter:'external-producer-not-a-disclosure-approval',...options};
    fs.writeFileSync(file,[...rows,manifest].map(JSON.stringify).join('\n')+'\n',{mode:0o600});
    return file;
  }
  const first=writeArchive('first',[a,b,c]),second=writeArchive('second',[a,revision]);
  const combined=await f.run(local,['index'],{instance:'local',archives:[first,second]},'combined');
  assert.equal(combined.status,0);assert.equal(combined.summary.complete,true);
  assert.equal(combined.summary.records,4);
  assert.equal(combined.summary.exact_duplicates,1);
  const indexManifest=combined.rows.at(-1);
  assert.equal(indexManifest.scope.groups.reduce((total,group)=>total+group.records,0),indexManifest.records);
  const reindex=await f.run(local,['index'],{instance:'local',archives:[combined.output]},'reindex');
  assert.equal(reindex.status,2);assert.equal(reindex.summary.records,0);
  assert.equal(reindex.rows.at(-1).errors[0].code,'source-archive-invalid');
  assert.equal(combined.rows.filter(r=>r.activity_id===a.activity_id).length,2);
  assert.notEqual(a.activity_id,c.activity_id);
  assert.equal(combined.rows.at(-1).scope.sources.length,2);
  assert.deepEqual(combined.rows.find(r=>r.activity_id===b.activity_id).refs,b.refs);
  assert.equal(combined.rows.find(r=>r.activity_id===a.activity_id).occurred_at,null);
  const rejected=[
    writeArchive('wrong-count',[a],{records:2}),
    writeArchive('wrong-source',[a],{source_instance_id:'other'}),
    writeArchive('wrong-scope',[a],{scope:{conversationIds:['group:b']}}),
    writeArchive('duplicate',[a,a]),
    writeArchive('tampered',[{...a,actor_id:'other'}]),
    writeArchive('wrong-version',[a],{schema_version:2}),
    writeArchive('bad-reply',[record('dingtalk','work','message',b.entity_id,{project_ref:null,actor_id:null,occurred_at:null,refs:[],payload:b.payload,omissions:[]})])
  ];
  for (const [i,file] of rejected.entries()) {
    const result=await f.run(local,['index'],{instance:'local',archives:[file]},'reject-'+i);
    assert.equal(result.status,2,file);assert.equal(result.summary.complete,false,file);
    assert.equal(result.summary.records,0,file);
    assert.equal(result.rows.at(-1).errors[0].code,'source-archive-invalid');
  }
  const partial=writeArchive('partial',[a],{complete:false,errors:[{code:'source-unavailable'}]});
  const result=await f.run(local,['index'],{instance:'local',archives:[partial]},'partial-index');
  assert.equal(result.status,2);assert.equal(result.summary.complete,false);
  assert.equal(result.summary.records,1);
  assert.equal(result.rows.at(-1).scope.sources[0].errors[0].code,'source-unavailable');
  const removed=await f.run(local,['dingtalk'],{},'removed');
  assert.equal(removed.summary.complete,false);
  assert.equal(removed.rows.length,0);
  assert.equal(digest([a.source,a.source_instance_id,a.entity_type,a.entity_id]),a.activity_id);
});
test('Redmine all states include historical assignment, own journals and all visible time entries',async t=>{
  const f=fixture(t), requests=[];
  const server=http.createServer((req,res)=>{
    const u=new URL(req.url,'http://localhost'); requests.push(u);
    const issue={id:42,project:{id:9},author:{id:2},assigned_to:{id:3},subject:'old',
      journals:[{id:11,user:{id:3},details:[{name:'assigned_to_id',old_value:'7',new_value:'3'}]},
        {id:12,user:{id:7},notes:'I investigated',details:[]},
        {id:13,user:{id:7},private_notes:true,notes:'private note',details:[]}]};
    let result;
    if(u.pathname==='/time_entries.json') result={offset:0,total_count:0,time_entries:[]};
    else if(u.pathname==='/issues.json') result={offset:0,total_count:1,issues:[{id:42,project:{id:9}}]};
    else if(u.pathname==='/issues/42.json') result={issue};
    else {res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify(result));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const result=await f.run(redmine,['activity-archive'],{instance:'test',projectIds:[9],userIds:[7],includeText:true},'redmine',
    {REDMINE_BASE_URL:'http://127.0.0.1:'+server.address().port,REDMINE_API_KEY:''});
  assert.equal(result.summary.complete,true);assert.equal(result.summary.records,3);
  assert.equal(requests.find(u=>u.pathname==='/issues.json').searchParams.get('status_id'),'*');
  assert(requests.filter(u=>['/issues.json','/time_entries.json'].includes(u.pathname)).every(u=>u.searchParams.get('subproject_id')==='!*'));
  assert(!requests.some(u=>u.searchParams.has('assigned_to_id')||u.searchParams.has('from')));
  const metadata=await f.run(redmine,['activity-archive'],{instance:'test',projectIds:[9],userIds:[7]},'redmine-metadata',
    {REDMINE_BASE_URL:'http://127.0.0.1:'+server.address().port,REDMINE_API_KEY:''});
  assert.equal(metadata.summary.complete,true);
  const transfer=metadata.rows.find(r=>r.entity_type==='journal'&&r.entity_id==='11');
  assert.equal(transfer.payload.details[0].old_assignee_id,7);
  assert.equal(transfer.payload.details[0].new_assignee_id,3);
  assert.equal(transfer.payload.details[0].old_value,null);
  assert.equal(metadata.rows.find(r=>r.entity_type==='journal'&&r.entity_id==='12').payload.notes,null);
  assert(!metadata.rows.some(r=>r.entity_id==='13'));
  assert(!JSON.stringify(metadata.rows).includes('private note'));
});
test('Redmine time entry referencing an issue moved to another project stays complete',async t=>{
  const f=fixture(t);
  const server=http.createServer((req,res)=>{
    const u=new URL(req.url,'http://localhost');
    let body;
    if(u.pathname==='/time_entries.json') body={offset:0,total_count:1,time_entries:[{id:500,project:{id:9},user:{id:7},issue:{id:42},hours:1,spent_on:'2024-01-02'}]};
    else if(u.pathname==='/issues.json') body={offset:0,total_count:0,issues:[]};
    else if(u.pathname==='/issues/42.json') body={issue:{id:42,project:{id:99},author:{id:7},journals:[]}};
    else {res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify(body));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const result=await f.run(redmine,['activity-archive'],{instance:'test',projectIds:[9],userIds:[7]},'redmine-moved-issue',
    {REDMINE_BASE_URL:'http://127.0.0.1:'+server.address().port,REDMINE_API_KEY:''});
  assert.equal(result.status,0);assert.equal(result.summary.complete,true);assert.equal(result.summary.records,1);
  assert.equal(result.rows[0].entity_type,'time-entry');
  assert(result.rows.at(-1).limitations.includes('time-entry-issues-outside-project-not-collected'));
});
test('Redmine pagination tolerates live total_count changes',async t=>{
  const f=fixture(t);
  const server=http.createServer((req,res)=>{
    const u=new URL(req.url,'http://localhost');
    res.setHeader('Content-Type','application/json');
    if(u.pathname==='/time_entries.json'){res.end(JSON.stringify({offset:0,total_count:0,time_entries:[]}));return;}
    if(u.pathname==='/issues.json'){
      const offset=Number(u.searchParams.get('offset'));
      const page=offset===0?{offset,total_count:2,issues:[{id:42,project:{id:9}}]}
        :offset===1?{offset,total_count:3,issues:[{id:43,project:{id:9}}]}
        :{offset,total_count:3,issues:[{id:44,project:{id:9}}]};
      res.end(JSON.stringify(page));return;
    }
    const id=Number(u.pathname.match(/^\/issues\/(\d+)\.json$/)?.[1]);
    if(id) res.end(JSON.stringify({issue:{id,project:{id:9},author:{id:7},journals:[]}}));
    else {res.writeHead(404);res.end();}
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const result=await f.run(redmine,['activity-archive'],{instance:'test',projectIds:[9],userIds:[7]},'redmine-live-count',
    {REDMINE_BASE_URL:'http://127.0.0.1:'+server.address().port,REDMINE_API_KEY:''});
  assert.equal(result.status,0);assert.equal(result.summary.complete,true);assert.equal(result.summary.records,3);
});
test('Redmine issue detail request failure remains partial',async t=>{
  const f=fixture(t);
  const server=http.createServer((req,res)=>{
    const u=new URL(req.url,'http://localhost');
    if(u.pathname==='/time_entries.json'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({offset:0,total_count:0,time_entries:[]}));return;}
    if(u.pathname==='/issues.json'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify({offset:0,total_count:1,issues:[{id:42,project:{id:9}}]}));return;}
    res.writeHead(404);res.end('not found');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const result=await f.run(redmine,['activity-archive'],{instance:'test',projectIds:[9],userIds:[7]},'redmine-404',
    {REDMINE_BASE_URL:'http://127.0.0.1:'+server.address().port,REDMINE_API_KEY:''});
  assert.equal(result.status,2);assert.equal(result.summary.complete,false);assert.equal(result.summary.records,0);
  assert(result.rows.at(-1).errors.some(error=>error.code==='issue-detail-failed'));
});
test('GitLab explicitly pages all states and finds participation through discussions',async t=>{
  const f=fixture(t), bin=path.join(f.dir,'glab');
  const fake = [
    '#!'+process.execPath,
    "const a=process.argv.slice(2); if(a[0]!=='api'||a[1]!=='--method'||a[2]!=='GET'||a[3]!=='--hostname'||a[4]!=='example.test') process.exit(2);",
    "const u=new URL(a[5],'https://example.test/'); const p=u.pathname; const page=Number(u.searchParams.get('page')); let r;",
    "if(p==='/projects/9') r={id:9}; else if(page>1) r=[];",
    "else if(p==='/projects/9/merge_requests'&&u.searchParams.get('state')==='all'&&u.searchParams.get('order_by')==='created_at'&&u.searchParams.get('sort')==='asc') r=[{id:1,iid:2,state:'closed',author:{id:3}}];",
    "else if(p==='/projects/9/merge_requests/2/discussions') r=[{id:'d',notes:[{id:5,author:{id:7},body:'review'}]}];",
    "else if(p==='/projects/9/issues') r=[];",
    "else if(p==='/projects/9/repository/commits'&&u.searchParams.get('all')==='true') r=[{id:'a'.repeat(40),author_email:'self@example.test',authored_date:'2020-01-01'}];",
    "else process.exit(3); console.log(JSON.stringify(r));"
  ].join('\n');
  fs.writeFileSync(bin,fake,{mode:0o700});
  const result=await f.run(gitlab,[],{instance:'test',host:'example.test',projectIds:[9],userIds:[7],
    authorEmails:['self@example.test'],includeText:true},'gitlab',{PATH:f.dir+path.delimiter+process.env.PATH});
  assert.equal(result.status,0);assert.equal(result.summary.complete,true);assert.equal(result.summary.records,3);
  assert(result.rows.some(r=>r.entity_type==='mr-note'));
  assert(result.rows.some(r=>r.entity_type==='commit'));
  assert.equal(result.rows.at(-1).scope.host,'example.test');
  assert.deepEqual(result.rows.at(-1).scope.authorEmails,['self@example.test']);
});
test('GitLab waits through rate limit responses instead of marking coverage partial', async t => {
  const f=fixture(t), bin=path.join(f.dir,'glab'), marker=path.join(f.dir,'throttled-once');
  const fake = [
    '#!'+process.execPath,
    "const fs=require('fs'); const a=process.argv.slice(2); if(a[0]!=='api') process.exit(2);",
    "const u=new URL(a[5],'https://example.test/'); const p=u.pathname; const page=Number(u.searchParams.get('page')); let r;",
    "if(p==='/projects/9') r={id:9}; else if(page>1) r=[];",
    "else if(p==='/projects/9/merge_requests'&&u.searchParams.get('state')==='all') r=[{id:1,iid:2,state:'merged',author:{id:7},title:'tire',description:'body'}];",
    "else if(p==='/projects/9/merge_requests/2/discussions'){ if(!fs.existsSync('"+marker+"')){ fs.writeFileSync('"+marker+"','1'); process.stderr.write('glab: HTTP 429\\n'); process.exit(1); } r=[]; }",
    "else if(p==='/projects/9/issues') r=[];",
    "else if(p==='/projects/9/repository/commits') r=[];",
    "else process.exit(3); console.log(JSON.stringify(r));"
  ].join('\n');
  fs.writeFileSync(bin,fake,{mode:0o700});
  const result=await f.run(gitlab,[],{instance:'test',host:'example.test',projectIds:[9],userIds:[7],
    authorEmails:['self@example.test'],includeText:true},'gitlab-429',
    {PATH:f.dir+path.delimiter+process.env.PATH,TOOLKIT_GITLAB_RATE_LIMIT_WAIT_MS:'1',TOOLKIT_GITLAB_MIN_GAP_MS:'0'});
  assert.equal(result.status,0);assert.equal(result.summary.complete,true);
  assert(result.rows.some(r=>r.entity_type==='mr'&&r.payload.title==='tire'));
});
test('Archive inputs reject invalid UTF-8 and source configurations reject invalid fields', async t => {
  const f=fixture(t), root=fs.mkdtempSync(path.join(os.tmpdir(),'archive-utf8-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const row=record('other','work','item','1',{project_ref:null,actor_id:null,occurred_at:null,refs:[],omissions:[],payload:{text:'\uFFFD'}});
  const manifest={schema_version:1,kind:'manifest',source:'other',source_instance_id:'work',scope:{},complete:true,records:1,exact_duplicates:0,errors:[],limitations:[],credential_filter:'x'};
  const encoded=Buffer.from([JSON.stringify(row),JSON.stringify(manifest)].join('\n')+'\n');
  const marker=Buffer.from('\uFFFD','utf8'), index=encoded.indexOf(marker);
  const file=path.join(f.dir,'bad-utf8-input.jsonl');
  fs.writeFileSync(file,Buffer.concat([encoded.subarray(0,index),Buffer.from([0xff]),encoded.subarray(index+marker.length)]));
  const result=await f.run(local,['index'],{instance:'work',archives:[file]},'invalid-utf8');
  assert.equal(result.status,2);assert.equal(result.summary.complete,false);assert.equal(result.summary.records,0);
  assert.equal(result.rows.at(-1).errors[0].code,'source-archive-invalid');
  const crFile=path.join(f.dir,'cr-input.jsonl');
  fs.writeFileSync(crFile,[row,manifest].map(JSON.stringify).join('\r')+'\r');
  const cr=await f.run(local,['index'],{instance:'work',archives:[crFile]},'cr-index');
  assert.equal(cr.status,0);assert.equal(cr.summary.complete,true);assert.equal(cr.summary.records,1);
  const invalid=await f.run(local,['index'],{instance:'work',archives:[file],extra:1},'invalid-config');
  assert.equal(invalid.status,1);assert.equal(invalid.summary.complete,false);assert(!fs.existsSync(invalid.output));
  const relative=await f.run(local,['index'],{instance:'work',archives:['relative.jsonl']},'relative-input');
  assert.equal(relative.status,1);assert(!fs.existsSync(relative.output));
  const missing=await f.run(local,['index'],{instance:'work',archives:[path.join(f.dir,'missing.jsonl')]},'missing-input');
  assert.equal(missing.status,2);assert.equal(missing.summary.records,0);
  assert.equal(missing.rows.at(-1).errors[0].code,'source-archive-unavailable');
  const badPiRoot=path.join(root,'pi-bad'), badSessions=path.join(badPiRoot,'sessions');
  fs.mkdirSync(badSessions,{recursive:true});
  const header=JSON.stringify({type:'session',id:'s',cwd:badPiRoot,version:3});
  fs.writeFileSync(path.join(badSessions,'s.jsonl'),Buffer.concat([Buffer.from(header+'\n'),Buffer.from([0x7b,0xff,0x7d,0x0a])]));
  const badPi=await f.run(local,['pi'],{instance:'work',roots:[badSessions],projectRoots:[badPiRoot]},'pi-invalid-utf8');
  assert.equal(badPi.status,2);assert.equal(badPi.summary.complete,false);assert.equal(badPi.summary.records,1);
  assert(badPi.rows.at(-1).errors.some(error=>error.code==='invalid-jsonl'));
  assert.throws(()=>redmineSource({instance:'x',projectIds:[1],userIds:[2],unknown:true}),/Unknown redmine config/);
  assert.throws(()=>redmineSource({instance:'x',projectIds:[1],userIds:[2],includeText:'yes'}),/includeText/);
  assert.throws(()=>gitlabSource({instance:'x',host:'bad/host',projectIds:[1],userIds:[2],authorEmails:['a@b']}),/invalid host/);
  assert.throws(()=>gitlabSource({instance:'x',host:'example.test',projectIds:[1],userIds:[2],authorEmails:['A@b','a@b']}),/Duplicate authorEmails/);
  assert.throws(()=>piSource({instance:'x',roots:[root],projectRoots:[root],includeToolText:1}),/includeToolText/);
});

test('Pi skips subagent artifact directories without marking coverage partial', async t => {
  const f = fixture(t), root=path.join(f.dir,'sessions'), project=path.join(f.dir,'project');
  const artifactDir=path.join(root,'project','subagent-artifacts');
  fs.mkdirSync(artifactDir,{recursive:true});fs.mkdirSync(project,{recursive:true});
  fs.writeFileSync(path.join(root,'project','s.jsonl'),[
    {type:'session',id:'session',cwd:project,version:3,timestamp:'2020-01-01T00:00:00Z'},
    {type:'message',id:'a',message:{role:'user',content:'work'}}
  ].map(JSON.stringify).join('\n')+'\n');
  fs.writeFileSync(path.join(artifactDir,'x_transcript.jsonl'),
    JSON.stringify({version:1,recordType:'message',source:'foreground',role:'user',text:'artifact'})+'\n');
  const result=await f.run(local,['pi'],{instance:'local',roots:[root],projectRoots:[project]},'pi-artifact');
  assert.equal(result.status,0);assert.equal(result.summary.complete,true);assert.equal(result.summary.records,2);
  assert(!JSON.stringify(result.rows).includes('artifact'));
});
test('Pi malformed fields are preserved as omitted values with partial coverage', async t => {
  const f=fixture(t), root=path.join(f.dir,'sessions'), project=path.join(f.dir,'project');
  fs.mkdirSync(root,{recursive:true});fs.mkdirSync(project,{recursive:true});
  const rows=[
    {type:'session',id:'session',cwd:project,timestamp:{bad:true}},
    {type:'message',id:'a',timestamp:'2020-01-01T00:00:00Z',message:{role:'user',content:[{type:'text',text:'valid'}]}},
    {type:'message',id:'b',timestamp:{bad:true},message:{role:'assistant',content:'kept'}},
    {type:'message',id:'c',timestamp:'',message:{role:{bad:true},content:'kept'}},
    null
  ];
  fs.writeFileSync(path.join(root,'sessions.jsonl'),rows.map(JSON.stringify).join('\n')+'\n');
  const result=await f.run(local,['pi'],{instance:'local',roots:[root],projectRoots:[project],includeText:true},'pi-bad-fields');
  assert.equal(result.status,2);assert.equal(result.summary.complete,false);assert.equal(result.summary.records,4);
  const manifest=result.rows.at(-1);
  assert(manifest.errors.some(e=>e.code==='invalid-session-header'));
  assert(manifest.errors.some(e=>e.code==='invalid-session-entry'));
  assert(manifest.errors.some(e=>e.code==='invalid-session-entry'&&e.locator?.line===5&&typeof e.locator.file==='string'));
  const session=result.rows.find(r=>r.entity_id==='session');
  assert.equal(session.occurred_at,null);assert(session.omissions.includes('occurred_at:invalid'));
  const b=result.rows.find(r=>r.payload?.entry_id==='b');
  assert.equal(b.occurred_at,null);assert(b.omissions.includes('occurred_at:invalid'));
  assert.equal(b.payload.text,'kept');
  const c=result.rows.find(r=>r.payload?.entry_id==='c');
  assert.equal(c.occurred_at,null);assert.equal(c.actor_id,null);
  assert(c.omissions.includes('occurred_at:invalid'));assert(c.omissions.includes('actor_id:invalid'));
  assert.equal(c.payload.text,'kept');
});

test('Redmine archive failure output and malformed API shapes remain partial', async t => {
  const f=fixture(t);
  const invalidConfig=await f.run(redmine,['activity-archive'],{instance:'x',projectIds:[1],userIds:[2],unknown:true},'redmine-invalid');
  assert.equal(invalidConfig.status,1);
  assert.equal(invalidConfig.summary.error,'invalid-config-or-archive-failure');
  assert.match(invalidConfig.stderr,/Unknown redmine config field/);
  assert(!fs.existsSync(invalidConfig.output));
  const server=http.createServer((req,res)=>{
    const u=new URL(req.url,'http://localhost');
    let body;
    if(u.pathname==='/time_entries.json') body={offset:0,total_count:0,time_entries:[]};
    else if(u.pathname==='/issues.json') body={offset:0,total_count:1,issues:[{id:42,project:{id:9}}]};
    else if(u.pathname==='/issues/42.json') body={issue:{id:42,project:{id:9},journals:'invalid'}};
    else {res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify(body));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const malformed=await f.run(redmine,['activity-archive'],{instance:'test',projectIds:[9],userIds:[7]},'redmine-shape',
    {REDMINE_BASE_URL:'http://127.0.0.1:'+server.address().port,REDMINE_API_KEY:''});
  assert.equal(malformed.status,2);assert.equal(malformed.summary.complete,false);
  assert(malformed.rows.at(-1).errors.some(e=>e.code==='issue-detail-failed'));
});

test('Malformed GitLab API shape remains partial instead of fatal', async t => {
  const f=fixture(t);
  const bin=path.join(f.dir,'glab');
  fs.writeFileSync(bin,'#!/usr/bin/env node\nconsole.log("null");\n',{mode:0o700});
  const malformed=await f.run(gitlab,[],{instance:'test',host:'example.test',projectIds:[9],userIds:[7],authorEmails:['self@example.test']},'gitlab-shape',
    {PATH:f.dir+path.delimiter+process.env.PATH});
  assert.equal(malformed.status,2);assert.equal(malformed.summary.complete,false);
  assert(malformed.rows.at(-1).errors.some(e=>e.code==='project-unavailable'));
});

test('GitLab commit export falls back to ref pages when all=true repeats', async t => {
  const f=fixture(t), bin=path.join(f.dir,'glab');
  const fake = [
    '#!'+process.execPath,
    "const a=process.argv.slice(2); if(a[0]!=='api'||a[1]!=='--method'||a[2]!=='GET'||a[3]!=='--hostname'||a[4]!=='example.test') process.exit(2);",
    "const u=new URL(a[5],'https://example.test/'); const p=u.pathname; let r;",
    "const mk=(i)=>({id:i,author_email:'self@example.test',authored_date:'2020-01-01T00:00:00Z',committed_date:'2020-01-01T00:00:00Z',title:'t',message:'m',parent_ids:[]});",
    "const num=(i)=>i.toString(16).padStart(40,'0');",
    "if(p==='/projects/9') r={id:9};",
    "else if(p==='/projects/9/merge_requests'||p==='/projects/9/issues') r=[];",
    "else if(p==='/projects/9/repository/commits'){",
    "  if(!u.searchParams.get('ref_name')) r=Array.from({length:100},(_,i)=>mk(num(i)));",
    "  else if(u.searchParams.get('ref_name')==='main'&&u.searchParams.get('page')==='1') r=[mk('f'.repeat(40))];",
    "  else r=[];",
    "}",
    "else if(p==='/projects/9/repository/branches'&&u.searchParams.get('page')==='1') r=[{name:'main'}];",
    "else if(p==='/projects/9/repository/branches'||p==='/projects/9/repository/tags') r=[];",
    "else process.exit(3); console.log(JSON.stringify(r));"
  ].join('\n');
  fs.writeFileSync(bin,fake,{mode:0o700});
  const result=await f.run(gitlab,[],{instance:'test',host:'example.test',projectIds:[9],userIds:[7],
    authorEmails:['self@example.test']},'gitlab-ref-fallback',{PATH:f.dir+path.delimiter+process.env.PATH});
  assert.equal(result.status,0,result.stdout);
  assert.equal(result.summary.complete,true);
  assert.equal(result.summary.records,101);
  assert(result.rows.some(row=>row.kind==='activity'&&row.entity_id.endsWith(':'+'f'.repeat(40))));
});
