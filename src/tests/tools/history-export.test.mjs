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
    return {summary,rows,output};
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
    {type:'message',id:'c',parentId:'a',message:{role:'user',content:[{type:'text',text:'password=unsafe'}]}}];
  fs.writeFileSync(file,rows.map(JSON.stringify).join('\n')+'\n');
  fs.copyFileSync(file,path.join(root,'copy.jsonl'));
  const cfg={instance:'local',roots:[root],projectRoots:[project],includeText:true};
  const one=await f.run(local,['pi'],cfg,'one');
  assert.equal(one.summary.complete,true);assert.equal(one.summary.records,4);
  assert.equal(one.summary.exact_duplicates,4);
  assert.equal(one.rows.find(r=>r.payload?.entry_id==='a').occurred_at,null);
  assert.equal(one.rows.find(r=>r.payload?.entry_id==='c').payload.text,null);
  assert.equal(one.rows.filter(r=>r.payload?.parent_id==='a').length,2);
  const two=await f.run(local,['pi'],cfg,'two');
  const combined=await f.run(local,['index'],{instance:'local',archives:[one.output,two.output]},'combined');
  assert.equal(combined.summary.complete,true);assert.equal(combined.summary.records,4);
  fs.writeFileSync(path.join(root,'nested','broken.jsonl'),'{bad\n');
  const partial=await f.run(local,['pi'],cfg,'partial');
  assert.equal(partial.summary.complete,false);
  const mixed=await f.run(local,['index'],{instance:'local',archives:[partial.output]},'mixed');
  assert.equal(mixed.summary.complete,false);
});
test('DingTalk import is explicitly mapped and conversation scoped',async t=>{
  const f=fixture(t), file=f.write('export.json',[{id:1,group:'work',from:'self',body:'old'},
    {id:2,group:'private',from:'self',body:'excluded'},{group:'work',from:'self',body:'no date'}]);
  const result=await f.run(local,['dingtalk'],{instance:'local',conversationIds:['work'],includeText:true,
    files:[{path:file,format:'json',fields:{id:'id',conversation:'group',sender:'from',text:'body'}}]},'ding');
  assert.equal(result.summary.complete,true);assert.equal(result.summary.records,2);
  assert(!JSON.stringify(result.rows).includes('excluded'));
  assert(result.rows.some(r=>r.omissions?.includes('message-id:derived')));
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
  assert(!requests.some(u=>u.searchParams.has('assigned_to_id')||u.searchParams.has('from')));
});
test('GitLab explicitly pages all states and finds participation through discussions',async t=>{
  const f=fixture(t), bin=path.join(f.dir,'glab');
  const fake = [
    '#!'+process.execPath,
    "const a=process.argv.slice(2); if(a[0]!=='api'||a[1]!=='--method'||a[2]!=='GET'||a[3]!=='--hostname'||a[4]!=='example.test') process.exit(2);",
    "const u=new URL(a[5],'https://example.test/'); const p=u.pathname; const page=Number(u.searchParams.get('page')); let r;",
    "if(p==='/projects/9') r={id:9}; else if(page>1) r=[];",
    "else if(p==='/projects/9/merge_requests'&&u.searchParams.get('state')==='all') r=[{id:1,iid:2,state:'closed',author:{id:3}}];",
    "else if(p==='/projects/9/merge_requests/2/discussions') r=[{id:'d',notes:[{id:5,author:{id:7},body:'review'}]}];",
    "else if(p==='/projects/9/issues') r=[];",
    "else if(p==='/projects/9/repository/commits'&&u.searchParams.get('all')==='true') r=[{id:'a'.repeat(40),author_email:'self@example.test',authored_date:'2020-01-01'}];",
    "else process.exit(3); console.log(JSON.stringify(r));"
  ].join('\n');
  fs.writeFileSync(bin,fake,{mode:0o700});
  const result=await f.run(gitlab,[],{instance:'test',host:'example.test',projectIds:[9],userIds:[7],
    authorEmails:['self@example.test'],includeText:true},'gitlab',{PATH:f.dir+path.delimiter+process.env.PATH});
  assert.equal(result.summary.complete,true);assert.equal(result.summary.records,3);
  assert(result.rows.some(r=>r.entity_type==='mr-note'));
  assert(result.rows.some(r=>r.entity_type==='commit'));
});
