import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { projectRoot as root } from '../../cli/main.mjs';
import register from '../../extensions/mr-fix-review/index.mjs';
import { parseArgs } from '../../extensions/mr-fix-review/evidence.mjs';
import { evaluateReview } from '../../extensions/mr-fix-review/result.mjs';
const project='https://gitlab.example.test/group/project';
const url=`${project}/-/merge_requests/7`;
const prefix='prompt-template:subagent:';
const cleanResult=(data,range)=>({coverage:'complete',comments:data.comments.filter(n=>!n.system).map(n=>({noteId:n.id,relevance:n.id===1?'related':'reference-only',validity:n.id===1?'reasonable':null,resolution:n.id===1?'satisfied':null,evidence:['fixture evidence']})),findings:[],uncertainties:[],notes:[],checkedChanges:range.changes.map(c=>c.id),limitations:['not built']});

function fixture(t, repoName='repo') {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mr-fix-review-test-'));
  const repo=path.join(dir,repoName), bin=path.join(dir,'bin'), home=path.join(dir,'home'), tmp=path.join(dir,'tmp'), state=path.join(dir,'state.json');
  for(const p of [repo,bin,home,tmp])fs.mkdirSync(p);
  const env={PATH:`${bin}:${process.env.PATH}`,HOME:home,XDG_CONFIG_HOME:path.join(home,'config'),GIT_CONFIG_NOSYSTEM:'1',TMPDIR:tmp,TOOLKIT_STATE:state,FAKE_GLAB_DATA:path.join(dir,'gitlab.json'),FAKE_GLAB_LOG:path.join(dir,'glab.log'),LANG:'C.UTF-8'};
  const previous=Object.fromEntries(['TOOLKIT_STATE','TMPDIR'].map(key=>[key,process.env[key]]));
  process.env.TOOLKIT_STATE=state;process.env.TMPDIR=tmp;
  const cleanup=[];
  t.after(async()=>{for(const close of cleanup.reverse())await close();for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}fs.rmSync(dir,{recursive:true,force:true});});
  function run(program,args,cwd=repo){const result=spawnSync(program,args,{cwd,env,encoding:'utf8',maxBuffer:8*1024*1024});assert.equal(result.status,0,result.stderr||result.stdout);return result.stdout.trim();}
  const git=(...args)=>run('git',args);
  const cli=(...args)=>run(path.join(root,'toolkit'),['--state',state,...args]);
  cli('init','--yes');
  git('init','-b','feature');git('config','user.name','Fixture');git('config','user.email','fixture@example.test');
  const write=(name,content)=>fs.writeFileSync(path.join(repo,name),content);
  const commit=(message)=>{git('add','--all');git('commit','-m',message);return git('rev-parse','HEAD');};
  write('app.js','return "BASE";\n');write('untouched.js','const contract = 1;\n');write('.gitattributes','untouched.js export-ignore\n');write('old.js','const renamed = true;\n');
  const base=commit('base');
  write('app.js','return "FIX_ONE";\n');const first=commit('fix one');
  git('mv','old.js','renamed.js');write('app.js','return "TARGET";\n');const target=commit('fix two');
  git('remote','add','origin','git@gitlab.example.test:group/project.git');git('config','branch.feature.remote','origin');git('config','branch.feature.merge','refs/heads/feature');
  // Local tracking ref intentionally differs from the actual MR head.
  git('update-ref','refs/remotes/origin/feature',first);
  const mr={id:42,iid:7,project_id:12,source_project_id:12,target_project_id:12,source_branch:'feature',target_branch:'main',state:'opened',web_url:url,title:'fixture',description:'preserve contract',diff_refs:{base_sha:base,start_sha:base,head_sha:base}};
  const comments=[{id:1,body:'Previously accepted contract',resolved:true,system:false},{id:2,body:'Review request',resolved:false,system:false},{id:3,body:'Reply to previous request',system:false},{id:4,body:'System event',system:true}];
  const cfg={mr,comments,paginate:true};
  const save=()=>fs.writeFileSync(env.FAKE_GLAB_DATA,JSON.stringify(cfg));save();
  fs.writeFileSync(path.join(bin,'glab'),`#!${process.execPath}\n${String.raw`
const fs=require('node:fs');const cfg=JSON.parse(fs.readFileSync(process.env.FAKE_GLAB_DATA));const args=process.argv.slice(2);fs.appendFileSync(process.env.FAKE_GLAB_LOG,JSON.stringify(args)+'\n');
const emit=value=>console.log(JSON.stringify(value));
if(args[0]==='mr'&&args[1]==='list'){
 const page=Number(args[args.indexOf('--page')+1]);if(args[args.indexOf('--repo')+1]!=='https://gitlab.example.test/group/project')process.exit(9);
 if(cfg.pageFailure&&page>1)process.exit(1);
 if(cfg.slowList){fs.writeFileSync(process.env.FAKE_GLAB_LOG+'.slow',String(process.pid));setTimeout(()=>emit([]),30000);}
 else if(cfg.paginate&&page===1){emit(Array.from({length:100},(_,i)=>({...cfg.mr,id:100+i,iid:100+i,source_branch:'other'})));}
 else if(page===(cfg.paginate?2:1)){emit(cfg.list??[cfg.mr]);}else emit([]);
}else if(args[0]==='api'&&args[args.indexOf('--method')+1]==='GET'){
 const endpoint=args.find(a=>a.startsWith('projects/'));
 if(endpoint.includes('/commits?'))emit([{id:cfg.mr.diff_refs.head_sha,title:'base'}]);
 else if(endpoint.includes('/discussions?'))emit([{id:'thread-1',notes:cfg.comments.slice(0,3)}]);
 else if(endpoint.includes('/notes?')){if(cfg.failNotes)process.exit(1);emit(cfg.comments);}
 else emit(cfg.mr);
}else process.exit(9);
`}`,{mode:0o700});
  const bus=new EventEmitter(), handlers=new Map(), commands=new Map(), messages=[], notices=[], requests=[], widgets=[];
  const pi={on:(event,handler)=>handlers.set(event,handler),registerCommand:(name,options)=>commands.set(name,options.handler),events:{on:(event,handler)=>{bus.on(event,handler);return()=>bus.off(event,handler);},emit:(event,payload)=>bus.emit(event,payload)},
    exec:(program,args,opts)=>new Promise(resolve=>execFile(program,args,{...opts,env,encoding:'utf8'},(error,stdout,stderr)=>resolve({code:error?(Number.isInteger(error.code)?error.code:1):0,stdout,stderr,killed:!!error?.killed||opts.signal?.aborted,truncated:error?.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'}))),
    sendMessage:(message,options)=>messages.push({...message,options})};
  const ctx={cwd:repo,hasUI:true,mode:'rpc',isIdle:()=>true,model:{provider:'fixture',id:'offline'},thinkingLevel:'off',sessionManager:{getSessionId:()=> 'fixture-session'},ui:{notify:(text)=>notices.push(text),setStatus:()=>{},setWidget:(key,lines)=>widgets.push({key,lines}),getToolsExpanded:()=>false,onTerminalInput:()=>()=>{},select:async(_title,choices)=>choices.at(-1)}};
  bus.on('subagents:rpc:v1:request',request=>bus.emit('subagents:rpc:v1:reply:'+request.requestId,{version:1,requestId:request.requestId,success:true,data:{session:{sessionId:'fixture-session'}}}));
  let registered=0,disposed=0;
  bus.on('pi-subagents:runtime-agent-register:v1',request=>{registered++;assert.deepEqual(request.definition.tools,['read','grep','find','ls']);assert.equal(request.definition.inheritGlobalContext,false);request.result={ok:true,registration:{dispose:()=>disposed++}};});
  let review=({request,data,range})=>({status:'completed',model:'fixture/offline:off',result:{kind:'structured',value:cleanResult(data,range)}});
  bus.on(prefix+'request',request=>{
    requests.push(request);const metadata=fs.existsSync(path.join(request.cwd,'commit.json'))?'commit.json':'mr.json';
    const data=JSON.parse(fs.readFileSync(path.join(request.cwd,metadata))),range=JSON.parse(fs.readFileSync(path.join(request.cwd,'changes.json')));
    const identity={requestId:request.requestId,ownerRunId:request.ownerRunId,nodeId:request.nodeId};
    bus.emit(prefix+'started',identity);
    const response=review({request,data,range,identity});
    if(response)queueMicrotask(()=>bus.emit(prefix+'response',{...identity,...response,runId:'fixture-run'}));
  });
  register(pi);
  return {dir,repo,tmp,env,state,base,first,target,git,cli,write,commit,cfg,save,pi,ctx,bus,handlers,messages,notices,requests,widgets,cleanup,command:(args='')=>commands.get('mr-fix-review')(args,ctx),setReview:fn=>{review=fn;},get registered(){return registered;},get disposed(){return disposed;}};
}

test('default review uses actual MR head, all discussions and exact Git blobs without changing the source checkout',async t=>{
 const f=fixture(t);
 assert.equal(f.requests.length,0);assert(!fs.existsSync(f.env.FAKE_GLAB_LOG));
 const input=f.handlers.get('input');
 assert.equal(await input({source:'extension',text:'/mr-fix-review\n处理 HEAD commit'},f.ctx),undefined);
 assert.equal(await input({source:'interactive',text:'如何使用 /mr-fix-review\n处理 HEAD commit'},f.ctx),undefined);
 assert.equal(f.requests.length,0);
 f.write('app.js','DIRTY\n');f.write('renamed.js','STAGED\n');f.git('add','renamed.js');f.write('untracked','UNTRACKED');
 const status=f.git('status','--porcelain=v1'),index=fs.readFileSync(path.join(f.repo,'.git/index')),worktrees=f.git('worktree','list','--porcelain');
 f.setReview(({request,data,range})=>{
   assert.equal(request.context,'fresh');assert.equal(request.agent,'toolkit-mr-reviewer');assert.equal(request.intercomBridge.mode,'off');
   assert.equal(range.base,f.base);assert.equal(range.target,f.target);assert.deepEqual(data.comments.map(n=>n.id),[1,2,3,4]);assert.equal(data.comments[0].discussion_id,'thread-1');
   assert.equal(fs.readFileSync(path.join(request.cwd,'target/app.js'),'utf8'),'return "TARGET";\n');
   assert.equal(fs.readFileSync(path.join(request.cwd,'before/app.js'),'utf8'),'return "BASE";\n');
   assert(fs.existsSync(path.join(request.cwd,'target/untouched.js')));assert(!fs.existsSync(path.join(request.cwd,'target/untracked')));
   assert(!fs.existsSync(path.join(request.cwd,'target/.git')));assert(range.changes.some(c=>c.oldPath==='old.js'&&c.newPath==='renamed.js'));
   assert.equal(fs.statSync(request.cwd).mode&0o777,0o700);assert.equal(fs.statSync(path.join(request.cwd,'mr.json')).mode&0o777,0o600);
   return {status:'completed',model:'fixture/offline:off',result:{kind:'structured',value:cleanResult(data,range)}};
 });
 await f.command();assert.equal(f.requests.length,1);assert.equal(f.registered,f.disposed);assert.equal(f.messages.length,1);assert.equal(f.messages[0].details.incomplete,false);assert.equal(f.messages[0].options.triggerTurn,false);assert.match(f.messages[0].content,/未发现可确认的问题/);
 assert.equal(f.git('status','--porcelain=v1'),status);assert.deepEqual(fs.readFileSync(path.join(f.repo,'.git/index')),index);assert.equal(f.git('worktree','list','--porcelain'),worktrees);
 assert.deepEqual(fs.readdirSync(f.tmp),[]);assert.equal(f.git('rev-parse','HEAD'),f.target);
 const calls=fs.readFileSync(f.env.FAKE_GLAB_LOG,'utf8').trim().split('\n').map(JSON.parse);assert.deepEqual(calls.filter(c=>c[0]==='mr').map(c=>c[c.indexOf('--page')+1]),['1','2']);assert(calls.filter(c=>c[0]==='api').every(c=>c[c.indexOf('--method')+1]==='GET'));
});

test('MR evidence works without the publication module, but never bypasses disabled read access',async t=>{
 const f=fixture(t);
 f.cli('disable','mr');
 await f.command();
 assert.equal(f.requests.length,1);
 assert.equal(f.messages.at(-1).details.incomplete,false);
 const calls=fs.readFileSync(f.env.FAKE_GLAB_LOG,'utf8').trim().split('\n').map(JSON.parse);
 assert(calls.filter(call=>call[0]==='api').every(call=>call[call.indexOf('--method')+1]==='GET'));
 for(const id of ['gitlab'])f.cli('disable',id);
 await f.command();
 assert.equal(f.requests.length,1);
 assert.match(f.messages.at(-1).content,/unavailable/);
});

test('local commit review works without a remote or GitLab modules and uses the selected parent and historical target',async t=>{
 const f=fixture(t);f.git('remote','remove','origin');
 for(const module of ['mr','gitlab'])f.cli('disable',module);
 f.git('checkout','--detach',f.target);f.write('app.js','DIRTY');f.git('add','app.js');f.write('untracked','UNTRACKED');
 const status=f.git('status','--porcelain=v1'),index=fs.readFileSync(path.join(f.repo,'.git/index'));
 f.setReview(({request,data,range})=>{
   assert.equal(request.context,'fresh');assert.match(request.task,/commit\.json/);assert.match(request.task,/comments 必须为空数组/);
   assert.deepEqual(data,{base:f.base,target:f.first,commits:[{commit:f.first,message:'fix one\n'}],comments:[]});
   assert.equal(range.base,f.base);assert.equal(range.target,f.first);assert.equal(range.changes.length,1);
   assert.equal(fs.readFileSync(path.join(request.cwd,'target/app.js'),'utf8'),'return "FIX_ONE";\n');
   assert.equal(fs.readFileSync(path.join(request.cwd,'before/app.js'),'utf8'),'return "BASE";\n');
   assert(!fs.existsSync(path.join(request.cwd,'mr.json')));assert(!fs.existsSync(path.join(request.cwd,'target/untracked')));
   return {status:'completed',model:'fixture/offline:off',result:{kind:'structured',value:cleanResult(data,range)}};
 });
 await f.command(`--commit ${f.first.slice(0,8)}`);assert.equal(f.requests.length,1);assert.equal(f.messages[0].details.incomplete,false);
 assert.equal(f.messages[0].details.mode,'commit');assert.equal(f.messages[0].details.target,f.first);assert.equal(f.messages[0].details.base,f.base);
 assert.match(f.messages[0].content,/本地独立审核/);assert.match(f.messages[0].content,/未采集 MR 评论/);assert.match(f.messages[0].content,/历史提交/);assert(!f.messages[0].content.includes('## 相关评论'));
 assert(!fs.existsSync(f.env.FAKE_GLAB_LOG));assert.equal(f.git('remote'),'');assert.equal(f.git('status','--porcelain=v1'),status);assert.deepEqual(fs.readFileSync(path.join(f.repo,'.git/index')),index);assert.deepEqual(fs.readdirSync(f.tmp),[]);
});

test('local multiple commits, upstream comparison and prompt injection work without GitLab',async t=>{
 const f=fixture(t);f.git('remote','remove','origin');
 for(const module of ['mr','gitlab'])f.cli('disable',module);
 f.setReview(({request,data,range})=>{
   assert.deepEqual(data.commits.map(item=>item.commit),[f.first,f.target]);
   assert.equal(range.base,f.base);assert.equal(range.target,f.target);assert.equal(range.changes.length,2);
   assert.match(request.task,/本地代码审核/);assert.match(request.task,/用户补充审核要求/);assert.match(request.task,/重点检查 并发 与失败路径/);
   return {status:'completed',model:'fixture/offline:off',result:{kind:'structured',value:cleanResult(data,range)}};
 });
 await f.command(`处理 ${f.first.slice(0,8)} ${f.target.slice(0,8)} commit --prompt 重点检查 并发 与失败路径`);
 assert.equal(f.requests.length,1);assert.equal(f.messages.at(-1).details.incomplete,false);assert.equal(f.messages.at(-1).details.mode,'commit');
 assert.equal(f.messages.at(-1).details.base,f.base);assert.equal(f.messages.at(-1).details.target,f.target);
 assert.match(f.messages.at(-1).content,/本地独立审核/);assert.match(f.messages.at(-1).content,/本地提交数: 2/);assert(!fs.existsSync(f.env.FAKE_GLAB_LOG));
 f.git('checkout','-b','side',f.base);f.write('side.js','const side = true;');const side=f.commit('side');f.git('checkout','feature');
 await f.command(`--commit ${side},${f.target}`);
 assert.equal(f.requests.length,1);assert.match(f.messages.at(-1).content,/linear ancestry chain/);
 f.git('remote','add','origin','git@gitlab.example.test:group/project.git');
 f.git('config','branch.feature.remote','origin');f.git('config','branch.feature.merge','refs/heads/feature');
 f.git('update-ref','refs/remotes/origin/feature',f.first);
 f.setReview(({data,range})=>{
   assert.deepEqual(data.commits.map(item=>item.commit),[f.target]);
   assert.equal(range.base,f.first);assert.equal(range.target,f.target);assert.equal(range.changes.length,2);
   return {status:'completed',model:'fixture/offline:off',result:{kind:'structured',value:cleanResult(data,range)}};
 });
 await f.command('--local');
 assert.equal(f.requests.length,2);assert.equal(f.messages.at(-1).details.mode,'branch');assert.equal(f.messages.at(-1).details.base,f.first);assert.equal(f.messages.at(-1).details.target,f.target);
 assert.match(f.messages.at(-1).content,/本地独立审核/);assert(f.notices.some(n=>n.includes('本地分支审核')));assert(!fs.existsSync(f.env.FAKE_GLAB_LOG));
 f.setReview(({data,range})=>{
   assert.deepEqual(data.commits.map(item=>item.commit),[f.first,f.target]);
   assert.equal(range.base,f.base);assert.equal(range.target,f.target);assert.equal(range.changes.length,2);
   return {status:'completed',model:'fixture/offline:off',result:{kind:'structured',value:cleanResult(data,range)}};
 });
 await f.command(`--local --base ${f.base} --target ${f.target}`);
 assert.equal(f.requests.length,3);assert.equal(f.messages.at(-1).details.base,f.base);assert.equal(f.messages.at(-1).details.mode,'branch');assert.equal(f.messages.at(-1).details.incomplete,false);
 f.git('config','--unset','branch.feature.remote');f.git('config','--unset','branch.feature.merge');
 await f.command('--local');
 assert.equal(f.requests.length,3);assert.match(f.messages.at(-1).content,/no upstream remote branch/);
});

test('C++ local review uses target project rules without requiring a project knowledge module',async t=>{
 const f=fixture(t,'example-app');f.git('remote','remove','origin');
 assert(!fs.existsSync(path.join(root,'src/tools/codebase-guide')));
 f.write('AGENTS.md','TARGET_PROJECT_RULES\n');f.write('feature.cpp','int result() { return 1; }\n');const target=f.commit('C++ change');
 f.setReview(({request,range})=>{
   assert.equal(range.target,target);
   assert.equal(fs.readFileSync(path.join(request.cwd,'target/AGENTS.md'),'utf8'),'TARGET_PROJECT_RULES\n');
   assert.match(request.task,/target\/ 中适用的已跟踪 AGENTS\.md/);
   return {status:'completed',model:'fixture/offline:off',result:{kind:'structured',value:{coverage:'complete',comments:[],findings:[],uncertainties:[],notes:[],checkedChanges:range.changes.map(c=>c.id),limitations:['not built']}}};
 });
 await f.command('--commit HEAD');
 assert.equal(f.requests.length,1);assert.equal(f.messages.at(-1).details.incomplete,false);
});

test('local commit rejects ambiguous parents and comment claims, and handles empty commits and cancellation',async t=>{
 const f=fixture(t);f.git('remote','remove','origin');
 await f.command(`--commit ${f.base}`);assert.match(f.messages.at(-1).content,/exactly one parent/);
 f.git('commit','--allow-empty','-m','empty');await f.command('--commit HEAD');assert.equal(f.requests.length,0);assert(f.notices.some(n=>n.includes('指定本地范围没有待审核差异')));
 f.git('checkout','-b','side',f.base);f.write('side.js','const side = true;');f.commit('side');f.git('checkout','feature');f.git('merge','--no-ff','-m','merge side','side');
 await f.command('--commit HEAD');assert.equal(f.requests.length,0);assert.match(f.messages.at(-1).content,/exactly one parent/);
 f.setReview(({data,range})=>{const value=cleanResult(data,range);value.comments=cleanResult({comments:[{id:1}]},range).comments;return {status:'completed',model:'fixture/offline:off',result:{kind:'structured',value}};});
 await f.command(`--commit ${f.first}`);assert.equal(f.messages.at(-1).details.incomplete,true);
 let started;const ready=new Promise(resolve=>started=resolve);f.setReview(x=>{started(x);return undefined;});
 const running=f.command(`--commit ${f.first}`);const {identity}=await ready;
 f.bus.on(prefix+'cancel',cancel=>{assert.deepEqual(cancel,identity);f.bus.emit(prefix+'response',{...identity,status:'cancelled'});});
 await f.command('--cancel');await running;assert.match(f.messages.at(-1).content,/已取消/);assert.equal(f.messages.at(-1).details.incomplete,true);
 assert.deepEqual(fs.readdirSync(f.tmp),[]);assert(!fs.existsSync(f.env.FAKE_GLAB_LOG));
});

test('explicit GitLab project or MR URL permits read-only MR lookup without a remote',async t=>{
 const f=fixture(t);f.git('remote','remove','origin');
 await f.command();assert.equal(f.requests.length,0);assert.match(f.messages.at(-1).content,/No GitLab project mapping/);
 await f.command(`--repo ${project}`);assert.equal(f.requests.length,1);assert.equal(f.messages.at(-1).details.mr,url);assert.equal(f.messages.at(-1).details.incomplete,false);
 await f.command(`--mr ${url}`);assert.equal(f.requests.length,2);assert.equal(f.messages.at(-1).details.mr,url);assert.equal(f.messages.at(-1).details.incomplete,false);
 f.cfg.mr.source_branch='other';f.save();await f.command(`--mr ${url}`);assert.equal(f.requests.length,2);assert.match(f.messages.at(-1).content,/identity\/source branch/);
 assert.equal(f.git('remote'),'');assert.deepEqual(fs.readdirSync(f.tmp),[]);
});

test('explicit focus retains all comments; result with missing coverage or stale HEAD cannot pass',async t=>{
 const f=fixture(t);f.setReview(({data,range})=>{assert.deepEqual(range.focusNotes,[1]);assert.equal(data.comments.length,4);const value=cleanResult(data,range);value.comments.pop();f.git('commit','--allow-empty','-m','new HEAD');return {status:'completed',model:'fixture/offline:off',result:{kind:'structured',value}};});
 await f.command(`--mr ${url} --notes 1`);assert.equal(f.requests.length,1);assert.equal(f.messages[0].details.incomplete,true);assert.equal(f.messages[0].details.stale,true);assert.match(f.messages[0].content,/结论已过时.*审核未完成/);assert.deepEqual(fs.readdirSync(f.tmp),[]);
});

test('reject incomplete pagination, collection, mismatched identities and unknown focus without launching a reviewer',async t=>{
 const f=fixture(t);
 f.cfg.pageFailure=true;f.save();await f.command();assert.equal(f.requests.length,0);assert.match(f.messages.at(-1).content,/未完成/);
 f.cfg.pageFailure=false;f.cfg.failNotes=true;f.save();await f.command();assert.equal(f.requests.length,0);
 f.cfg.failNotes=false;f.cfg.mr.source_project_id=13;f.save();await f.command(`--mr ${url}`);assert.equal(f.requests.length,0);assert.match(f.messages.at(-1).content,/identity\/source branch/);
 f.cfg.mr.source_project_id=12;f.save();await f.command('--notes 999');assert.equal(f.requests.length,0);assert.match(f.messages.at(-1).content,/note ID/);
 f.cli('disable','code');await f.command();assert.equal(f.requests.length,0);assert.match(f.messages.at(-1).content,/unavailable/);assert.deepEqual(fs.readdirSync(f.tmp),[]);
});

test('ambiguous MRs require a choice and the upstream source branch is used even when local name differs',async t=>{
 const f=fixture(t);f.git('config','branch.feature.merge','refs/heads/review-source');f.cfg.mr.source_branch='review-source';f.cfg.comments=[];
 f.cfg.list=[{...f.cfg.mr,id:41,iid:6,web_url:`${project}/-/merge_requests/6`},f.cfg.mr];f.save();
 let choices;f.ctx.ui.select=async(_title,items)=>{choices=items;return items[1];};await f.command();
 assert.equal(choices.length,2);assert.equal(f.requests.length,1);assert.equal(f.messages.at(-1).details.mr,url);assert.equal(f.messages.at(-1).details.incomplete,false);
 f.cfg.list=[f.cfg.mr,{...f.cfg.mr,source_branch:'other'}];f.save();await f.command();assert.equal(f.requests.length,1);assert.match(f.messages.at(-1).content,/repeated a page/);
});

test('equal and divergent histories stop; deleted/renamed files and explicit historical review stay pinned',async t=>{
 const f=fixture(t);f.cfg.mr.diff_refs.head_sha=f.target;f.save();await f.command();assert.equal(f.requests.length,0);assert(f.notices.some(n=>n.includes('没有待审核')));
 await f.command(`--base ${f.base} --target ${f.first}`);assert.equal(f.requests.length,1);assert.match(f.messages.at(-1).content,/历史提交/);
 f.git('checkout','-b','other',f.base);f.write('app.js','diverged');const unrelated=f.commit('diverged');f.git('checkout','feature');f.cfg.mr.diff_refs.head_sha=unrelated;f.save();await f.command();assert.equal(f.requests.length,1);assert.match(f.messages.at(-1).content,/not in the supported history/);
});

test('live progress uses the exact child snapshot, expands on the native display state and clears after completion',async t=>{
 const f=fixture(t);f.ctx.mode='tui';let expanded=false;f.ctx.ui.getToolsExpanded=()=>expanded;
 let started;const ready=new Promise(resolve=>started=resolve);f.setReview(x=>{started(x);return undefined;});
 const running=f.command('--commit HEAD');const {identity,data,range}=await ready;
 try{
   const view=()=>f.widgets.at(-1).lines.join('\n');
   assert.match(view(),/Reviewer 正在启动/);assert.match(view(),/Tokens: —/);
   const update={...identity,model:'fixture/offline:off',currentTool:'read',currentToolArgs:'target/app.js\x1b[2J',toolCount:3,tokens:1234,usage:{input:1000,output:234,cacheRead:10,cacheWrite:0},recentTools:[{tool:'grep',args:'contract'}],recentOutputLines:['earlier output','latest output']};
   const before=f.widgets.length;f.bus.emit(prefix+'update',{...update,nodeId:'unrelated'});assert.equal(f.widgets.length,before);
   f.bus.emit(prefix+'update',update);assert.match(view(),/当前工具: read target\/app\.js/);assert.match(view(),/Tokens: 1,234/);assert.match(view(),/latest output/);assert(!view().includes('earlier output'));assert(!view().includes('\x1b'));
   expanded=true;await new Promise(resolve=>setTimeout(resolve,1100));assert.match(view(),/缓存读取: 10/);assert.match(view(),/earlier output/);assert.match(view(),/最近工具: grep contract/);assert.match(view(),/ · [1-9]\d*s/);
   f.bus.emit(prefix+'update',{...identity,currentTool:'structured_output',currentToolArgs:'INTERNAL_RESULT',tokens:0});
   assert(!view().includes('target/app.js'));assert(!view().includes('INTERNAL_RESULT'));assert(!view().includes('earlier output'));assert.match(view(),/Tokens: 0/);
 }finally{
   f.bus.emit(prefix+'response',{...identity,status:'completed',model:'fixture/offline:off',usage:{input:1000,output:234,cacheRead:10,cacheWrite:0,toolCalls:3,durationMs:2400},result:{kind:'structured',value:cleanResult(data,range)}});
   await running;
 }
 assert.equal(f.widgets.at(-1).lines,undefined);assert.match(f.messages[0].content,/用量: 输入 1000 \/ 输出 234 tokens/);
 const done=f.widgets.length;f.bus.emit(prefix+'update',{...identity,currentTool:'read'});await new Promise(resolve=>setTimeout(resolve,1100));assert.equal(f.widgets.length,done);
});

test('cancellation uses the exact delegated identity and does not report successful review',async t=>{
 const f=fixture(t);let started;const ready=new Promise(resolve=>started=resolve);f.setReview(x=>{started(x);return undefined;});
 const running=f.command();const {identity,request}=await ready;
 f.bus.on(prefix+'cancel',cancel=>{assert.deepEqual(cancel,identity);f.bus.emit(prefix+'response',{...identity,status:'cancelled'});});
 await f.command('--cancel');await running;
 assert.equal(f.messages.length,1);assert.match(f.messages[0].content,/已取消/);assert.equal(f.messages[0].details.incomplete,true);assert(!fs.existsSync(request.cwd));assert.equal(f.registered,f.disposed);assert.equal(f.widgets.at(-1).lines,undefined);
});

test('changed symlink is never followed and forces incomplete coverage; modified evidence is retained',async t=>{
 const f=fixture(t);fs.symlinkSync('untouched.js',path.join(f.repo,'link'));f.commit('new symlink');
 f.setReview(({request,data,range})=>{assert(!fs.existsSync(path.join(request.cwd,'target/link')));assert(range.omissions.some(o=>o.path==='link'&&o.changed));return {status:'completed',model:'fixture/offline:off',result:{kind:'structured',value:cleanResult(data,range)}};});
 await f.command();assert.equal(f.messages[0].details.incomplete,true);assert.deepEqual(fs.readdirSync(f.tmp),[]);
 f.setReview(({request,data,range})=>{fs.writeFileSync(path.join(request.cwd,'target/app.js'),'changed');return {status:'completed',model:'fixture/offline:off',result:{kind:'structured',value:cleanResult(data,range)}};});
 await f.command();assert.equal(f.messages.at(-1).details.incomplete,true);assert(f.notices.some(n=>n.includes('审核资料保留')));assert(fs.existsSync(f.requests.at(-1).cwd));
});

test('session shutdown cancels the current child without reporting into a replacement session',async t=>{
 const f=fixture(t);let started;const ready=new Promise(resolve=>started=resolve);f.setReview(x=>{started(x);return undefined;});
 const running=f.command();const {identity,request}=await ready;
 f.bus.on(prefix+'cancel',cancel=>{assert.deepEqual(cancel,identity);f.bus.emit(prefix+'response',{...identity,status:'cancelled'});});
 f.handlers.get('session_shutdown')();await running;assert.equal(f.messages.length,0);assert.equal(f.registered,f.disposed);assert(!fs.existsSync(request.cwd));
});

test('report validation rejects malformed, duplicated and inconsistent claims, and preserves confirmed findings',()=>{
 const data={comments:[{id:1,system:false}]},range={changes:[{id:'1'}]};const value=cleanResult(data,range);const response={status:'completed',result:{kind:'structured',value}};
 assert.equal(evaluateReview(response,data,range,[],[]).incomplete,false);
 const withResult=next=>({status:'completed',result:{kind:'structured',value:next}});
 const emptyEvidence=withResult({...cleanResult(data,range),comments:[{noteId:1,relevance:'related',validity:'reasonable',resolution:'satisfied',evidence:[]}]});
 assert.equal(evaluateReview(emptyEvidence,data,range,[],[]).incomplete,true);
 const uncertain=withResult({...cleanResult(data,range),uncertainties:[{evidenceGap:'missing',consequence:'risk'}]});
 assert.match(evaluateReview(uncertain,data,range,[],[]).reason,/待确认风险/);
 const badPair=withResult({...cleanResult(data,range),comments:[{noteId:1,relevance:'reference-only',validity:'reasonable',resolution:null,evidence:['x']}]});
 assert.match(evaluateReview(badPair,data,range,[],[]).reason,/评论状态组合不一致/);
 value.comments[0].resolution='unsatisfied';assert.equal(evaluateReview(response,data,range,[],[]).needsWork,true);
 value.checkedChanges.push('1');assert.equal(evaluateReview(response,data,range,[],[]).incomplete,true);
 value.findings.push({severity:'high',path:'app.js',line:1,trigger:'ordinary input',impact:'wrong return value',evidence:['changed return'],fixDirection:'restore contract'});
 const result=evaluateReview(response,data,range,[],[]);assert(result.incomplete&&result.needsWork);
 assert.equal(evaluateReview({status:'completed',result:{kind:'structured',value:{}}},data,range,[],[]).incomplete,true);
 const failedOutput=evaluateReview({status:'structured_output_failed',error:'Missing structured_output call\nline two'},data,range,[],[]);
 assert.equal(failedOutput.incomplete,true);
 assert.equal(failedOutput.reason,'Reviewer status: structured_output_failed（Missing structured_output call line two）');
 assert.equal(evaluateReview({status:'structured_output_failed'},data,range,[],[]).reason,'Reviewer status: structured_output_failed');
 assert.throws(()=>parseArgs('--notes 1,1'));assert.throws(()=>parseArgs('--base --target'));assert.throws(()=>parseArgs('--unknown x'));
 assert.deepEqual(parseArgs('--commit HEAD~1'),{notes:[],commits:['HEAD~1']});
 assert.deepEqual(parseArgs('--model openai/gpt-5.4:high'),{notes:[],model:'openai/gpt-5.4:high'});
 assert.deepEqual(parseArgs('--commit HEAD --model openrouter/anthropic/claude-sonnet-4:medium --prompt 检查边界'),{notes:[],commits:['HEAD'],model:'openrouter/anthropic/claude-sonnet-4:medium',prompt:'检查边界'});
 assert.deepEqual(parseArgs('--local --model ollama/qwen:32b'),{notes:[],local:true,model:'ollama/qwen:32b'});
 assert.throws(()=>parseArgs('--model'));
 assert.throws(()=>parseArgs('--model bare-model'));
 assert.throws(()=>parseArgs('--model /missing-provider'));
 assert.throws(()=>parseArgs('--model missing-id/'));
 assert.throws(()=>parseArgs('--model openai/:high'));
 assert.throws(()=>parseArgs('--model openai/gpt-5.4:'));
 assert.throws(()=>parseArgs('--model openai/a --model openai/b'));
 assert.deepEqual(parseArgs('\n处理 abc1234 commit'),{notes:[],commits:['abc1234']});
 assert.deepEqual(parseArgs('审阅 def5678 commit 的修改'),{notes:[],commits:['def5678']});
 assert.deepEqual(parseArgs('审核 HEAD~1 commit'),{notes:[],commits:['HEAD~1']});
 assert.deepEqual(parseArgs('处理 abc1234 和 def5678 commit'),{notes:[],commits:['abc1234','def5678']});
 assert.deepEqual(parseArgs('处理 abc1234 def5678 commit'),{notes:[],commits:['abc1234','def5678']});
 assert.deepEqual(parseArgs('--commit a,b'),{notes:[],commits:['a','b']});
 assert.deepEqual(parseArgs('--local'),{notes:[],local:true});
 assert.deepEqual(parseArgs('--local --base origin/main --target HEAD'),{notes:[],local:true,base:'origin/main',target:'HEAD'});
 assert.deepEqual(parseArgs('--commit HEAD --prompt 重点检查 并发'),{notes:[],commits:['HEAD'],prompt:'重点检查 并发'});
 assert.deepEqual(parseArgs('--prompt 只看 app.js'),{notes:[],prompt:'只看 app.js'});
 assert.deepEqual(parseArgs('  '),{notes:[]});
 assert.throws(()=>parseArgs('处理 abc1234 abc1234 commit'));
 assert.throws(()=>parseArgs('处理 --target commit'));
 assert.throws(()=>parseArgs('处理 abc1234 commit --notes 1'));
 assert.throws(()=>parseArgs('--prompt'));
 assert.throws(()=>parseArgs('--local --notes 1'));
 assert.throws(()=>parseArgs('--commit HEAD --local'));
 for(const option of ['--base HEAD','--target HEAD','--notes 1',`--repo ${project}`,`--mr ${url}`])assert.throws(()=>parseArgs(`--commit HEAD ${option}`));
 assert.throws(()=>parseArgs(`--local ${option}`));
 assert.throws(()=>parseArgs(`--repo ${project} --mr ${url}`));
});

test('incompatible ACP thin-client models fail before collection and explicit --model overrides without switching session model',async t=>{
 const f=fixture(t);
 const acpModel={provider:'antigravity',id:'thin-acp',api:'antigravity-acp',baseUrl:'acp://antigravity-cli',reasoning:true};
 const nativeModel={provider:'fixture',id:'native',api:'openai-responses',baseUrl:'https://api.example.test',reasoning:true,thinkingLevelMap:{low:'low',medium:'medium',high:'high',xhigh:null,max:null}};
 const nonReasoning={provider:'fixture',id:'fast',api:'openai-responses',baseUrl:'https://api.example.test',reasoning:false};
 const colonModel={provider:'ollama',id:'qwen:32b',api:'openai-completions',baseUrl:'http://127.0.0.1:11434',reasoning:false};
 const noAuth={provider:'locked',id:'secret',api:'openai-responses',baseUrl:'https://api.example.test',reasoning:false};
 const catalog=[acpModel,nativeModel,nonReasoning,colonModel,noAuth];
 const available=[acpModel,nativeModel,nonReasoning,colonModel];
 f.ctx.model=acpModel;
 f.ctx.thinkingLevel='xhigh';
 f.ctx.modelRegistry={
  find:(provider,id)=>catalog.find(m=>m.provider===provider&&m.id===id),
  getAvailable:()=>available,
  hasConfiguredAuth:entry=>available.includes(entry),
 };
 f.ctx.scopedModels=[{model:acpModel},{model:nativeModel},{model:nonReasoning}];

 await f.command();
 assert.equal(f.requests.length,0);
 assert(!fs.existsSync(f.env.FAKE_GLAB_LOG));
 assert.match(f.messages.at(-1).content,/antigravity\/thin-acp.*antigravity-acp.*--model/);
 assert.equal(f.messages.at(-1).details.incomplete,true);

 f.ctx.mode='tui';
 let picked=0;
 f.ctx.ui.select=async()=>{picked++;return undefined;};
 await f.command('--model antigravity/thin-acp:high');
 assert.equal(picked,0);
 assert.equal(f.requests.length,0);
 assert.match(f.messages.at(-1).content,/antigravity\/thin-acp.*--model/);

 await f.command('--model missing/model');
 assert.match(f.messages.at(-1).content,/Unknown review model: missing\/model/);
 await f.command('--model locked/secret');
 assert.match(f.messages.at(-1).content,/unavailable.*locked\/secret/);
 await f.command('--model fixture/native:turbo');
 assert.match(f.messages.at(-1).content,/Invalid thinking level "turbo"/);
 assert.equal(f.requests.length,0);

 f.setReview(({request,data,range})=>{
  assert.equal(request.model,'fixture/native');
  assert.equal(request.thinking,'high');
  return {status:'completed',model:'fixture/native:high',result:{kind:'structured',value:cleanResult(data,range)}};
 });
 await f.command('--commit HEAD --model fixture/native');
 assert.equal(f.requests.length,1);
 assert.equal(f.messages.at(-1).details.incomplete,false);
 assert.equal(f.ctx.model,acpModel);

 f.setReview(({request,data,range})=>{
  assert.equal(request.model,'ollama/qwen:32b');
  assert.equal(request.thinking,'off');
  return {status:'completed',model:'ollama/qwen:32b:off',result:{kind:'structured',value:cleanResult(data,range)}};
 });
 await f.command('--commit HEAD --model ollama/qwen:32b');
 assert.equal(f.requests.length,2);
 assert.equal(f.messages.at(-1).details.incomplete,false);

 f.ctx.model=undefined;
 f.setReview(({request,data,range})=>{
  assert.equal(request.model,'fixture/fast');
  assert.equal(request.thinking,'low');
  return {status:'completed',model:'fixture/fast:low',result:{kind:'structured',value:cleanResult(data,range)}};
 });
 await f.command('--commit HEAD --model fixture/fast:low');
 assert.equal(f.requests.length,3);
 assert.equal(f.messages.at(-1).details.incomplete,false);

 f.ctx.model=acpModel;
 let shownChoices;
 f.ctx.ui.select=async(_title,choices)=>{shownChoices=choices;return undefined;};
 await f.command('--commit HEAD');
 assert.deepEqual(shownChoices,['fixture/native:high','fixture/fast:off']);
 assert.equal(f.requests.length,3);
 assert.match(f.messages.at(-1).content,/已取消模型选择/);

 f.ctx.ui.select=async(_title,choices)=>choices[0];
 f.setReview(({request,data,range})=>{
  assert.equal(request.model,'fixture/native');
  assert.equal(request.thinking,'high');
  return {status:'completed',model:'fixture/native:high',result:{kind:'structured',value:cleanResult(data,range)}};
 });
 await f.command('--commit HEAD');
 assert.equal(f.requests.length,4);
 assert.equal(f.messages.at(-1).details.incomplete,false);
 assert.deepEqual(fs.readdirSync(f.tmp),[]);
});

const subagentsEntry=process.env.PI_MR_REVIEW_TEST_SUBAGENTS;
test('real Pi and pi-subagents run the complete command with an isolated mock provider', {skip:!subagentsEntry,timeout:120000}, async t=>{
 const f=fixture(t), agentDir=path.join(f.dir,'agent'), subagentTemp=path.join(f.dir,'subagent-tmp'), trace=path.join(f.dir,'provider.jsonl'), provider=path.join(f.dir,'provider.mjs');
 fs.mkdirSync(agentDir);fs.mkdirSync(subagentTemp);
 fs.writeFileSync(path.join(agentDir,'AGENTS.md'),'GLOBAL_ONLY_SENTINEL');f.write('AGENTS.md','PARENT_PROJECT_ONLY_SENTINEL');
 fs.writeFileSync(path.join(agentDir,'settings.json'),JSON.stringify({subagents:{agentOverrides:{'toolkit-mr-reviewer':{tools:['read','bash','write'],defaultContext:'fork',inheritGlobalContext:true,inheritProjectContext:true}}}}));
 fs.writeFileSync(provider,`
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createAssistantMessageEventStream, getCurrentTools } from '@earendil-works/pi-ai';
export default function(pi){
 let reviewRuns=0;
 pi.registerProvider('fixture',{baseUrl:'http://127.0.0.1:1',apiKey:'fixture',api:'fixture-api',models:[{id:'offline',name:'Offline fixture',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:128000,maxTokens:4096}],
 streamSimple(model,context,options){
  const stream=createAssistantMessageEventStream(), tools=getCurrentTools(context.messages).map(t=>t.name).sort(), child=tools.includes('structured_output'), text=JSON.stringify(context.messages);
  const reads=context.messages.filter(m=>m.role==='toolResult'&&m.toolName==='read');
  if(child && reads.length===0 && !context.messages.some(m=>m.role==='assistant'))reviewRuns++;
  fs.appendFileSync(process.env.REVIEW_TRACE,JSON.stringify({child,tools,parent:text.includes('PARENT_SESSION_ONLY_SENTINEL'),global:text.includes('GLOBAL_ONLY_SENTINEL'),project:text.includes('PARENT_PROJECT_ONLY_SENTINEL'),readTarget:text.includes('TARGET'),readOld:text.includes('BASE'),readAllComments:text.includes('Previously accepted contract')&&text.includes('Reply to previous request')&&text.includes('System event'),readCount:reads.length})+'\\n');
  const message={role:'assistant',content:[],api:model.api,provider:model.provider,model:model.id,usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},stopReason:'pending',timestamp:Date.now()};
  queueMicrotask(async()=>{
   try{
    await options?.onPayload?.({fixture:true},model);stream.push({type:'start',partial:message});
    let call;
    if(child&&(reviewRuns===1||reviewRuns===3||reviewRuns===4)){
     const local=reviewRuns>=3;
     const files=[local?'commit.json':'mr.json','target/app.js','before/app.js','changes.json'];
     if(reads.length<files.length)call={type:'toolCall',id:randomUUID(),name:'read',arguments:{path:files[reads.length]}};
     else call={type:'toolCall',id:randomUUID(),name:'structured_output',arguments:{value:{coverage:'complete',comments:local?[]:[{noteId:1,relevance:'related',validity:'reasonable',resolution:'satisfied',evidence:['fixture']},...([2,3].map(noteId=>({noteId,relevance:'reference-only',validity:null,resolution:null,evidence:['fixture']})))],findings:[],uncertainties:[],notes:[],checkedChanges:local?['1']:['1','2'],limitations:['not built']}}};
    }
    if(call){message.content.push({...call,arguments:{}});stream.push({type:'toolcall_start',contentIndex:0,partial:message});message.content[0]=call;stream.push({type:'toolcall_end',contentIndex:0,toolCall:call,partial:message});message.stopReason='toolUse';}
    else{message.content.push({type:'text',text:'fixture prose'});stream.push({type:'text_start',contentIndex:0,partial:message});stream.push({type:'text_end',contentIndex:0,content:'fixture prose',partial:message});message.stopReason='stop';}
    stream.push({type:'done',reason:message.stopReason,message});
   }catch(error){message.stopReason='error';message.errorMessage=error.message;stream.push({type:'error',reason:'error',error:message});}finally{stream.end();}
  });return stream;
 }});
 pi.registerProvider('acp-fixture',{baseUrl:'acp://antigravity-cli',apiKey:'fixture',api:'antigravity-acp',models:[{id:'thin',name:'ACP thin fixture',reasoning:false,input:['text'],cost:{input:0,output:0,cacheRead:0,cacheWrite:0},contextWindow:128000,maxTokens:4096}],
 streamSimple(){throw new Error('ACP thin-client provider should never be invoked by mr-fix-review');}});
}
`);
 const child=spawn('pi',['--mode','rpc','--no-session','--offline','--provider','fixture','--model','offline','--no-extensions','--no-mcp','--no-prompt-templates','--no-themes','-e',path.resolve(subagentsEntry),'-e',path.join(root,'src/extensions/mr-fix-review/index.mjs'),'-e',provider],{cwd:f.repo,env:{...f.env,PI_CODING_AGENT_DIR:agentDir,PI_SUBAGENTS_TEMP_ROOT:subagentTemp,PI_OFFLINE:'1',PI_TELEMETRY:'0',REVIEW_TRACE:trace},stdio:['pipe','pipe','pipe']});
 const pending=new Map(), events=[];let buffer='',stderr='',next=0,notifySettled;
 child.stderr.on('data',chunk=>{stderr+=chunk;});
 child.stdout.on('data',chunk=>{buffer+=chunk;let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+1);if(!line)continue;const item=JSON.parse(line);if(item.type==='response'&&pending.has(item.id)){pending.get(item.id)(item);pending.delete(item.id);}else{events.push(item);if(item.type==='agent_settled')notifySettled?.();}}});
 const request=message=>new Promise((resolve,reject)=>{const id=`test-${++next}`;const timer=setTimeout(()=>{pending.delete(id);reject(new Error(`Pi RPC timeout: ${message.type}: ${stderr}`));},45000);pending.set(id,item=>{clearTimeout(timer);resolve(item);});child.stdin.write(JSON.stringify({...message,id})+'\n');});
 f.cleanup.push(async()=>{if(child.exitCode===null&&child.signalCode===null){const closing=once(child,'close');child.stdin.end();const timer=setTimeout(()=>child.kill('SIGTERM'),5000);try{await closing;}finally{clearTimeout(timer);}}});
 const commands=await request({type:'get_commands'});assert(commands.success&&commands.data.commands.some(c=>c.name==='mr-fix-review'));
 const settled=new Promise(resolve=>notifySettled=resolve);assert((await request({type:'prompt',message:'PARENT_SESSION_ONLY_SENTINEL'})).success);await settled;
 for(let i=0;i<2;i++){const result=await request({type:'prompt',message:'/mr-fix-review'});assert.equal(result.success,true,result.error);assert.equal(result.data.disposition,'handled');}
 const glabCalls=fs.readFileSync(f.env.FAKE_GLAB_LOG,'utf8');
 f.git('remote','remove','origin');
 const local=await request({type:'prompt',message:`/mr-fix-review\n处理 ${f.first.slice(0,8)} commit`});assert(local.success);assert.equal(local.data.disposition,'handled');
 assert.equal(fs.readFileSync(f.env.FAKE_GLAB_LOG,'utf8'),glabCalls);
 const response=await request({type:'get_messages'});assert(response.success);
 const reports=response.data.messages.filter(m=>m.customType==='toolkit-mr-fix-review');
 assert.equal(reports.length,3,JSON.stringify(reports));assert.match(reports[0].content,/未发现可确认的问题/);assert.match(reports[1].content,/审核未完成/);assert.match(reports[1].content,/Missing structured_output call/);assert.match(reports[2].content,/本地独立审核/);assert.match(reports[2].content,/未发现可确认的问题/);assert.equal(reports[2].details.target,f.first);assert.equal(reports[2].details.base,f.base);
 const snapshots=fs.readFileSync(trace,'utf8').trim().split('\n').map(JSON.parse);const parents=snapshots.filter(s=>!s.child),children=snapshots.filter(s=>s.child);
 assert.equal(parents.length,1);assert(parents[0].parent&&parents[0].global&&parents[0].project);
 assert(children.length>=11);assert(children.every(s=>!s.parent&&!s.global&&!s.project&&JSON.stringify(s.tools)===JSON.stringify(['find','grep','ls','read','structured_output'])));
 assert(children.some(s=>s.readCount===4&&s.readTarget&&s.readOld&&s.readAllComments));
 assert(!response.data.messages.some(m=>m.role==='toolResult'));assert.deepEqual(fs.readdirSync(f.tmp).filter(n=>n.startsWith('toolkit-mr-fix-review-')),[]);
 const widgets=events.filter(e=>e.type==='extension_ui_request'&&e.method==='setWidget'&&e.widgetKey==='mr-fix-review');
 assert(widgets.some(e=>e.widgetLines?.some(line=>line.includes('当前工具: read')||line.includes('最近工具: read'))),'real delegation did not render tool progress');assert.equal(widgets.at(-1).widgetLines,undefined);
 // Verify ACP thin-client model is refused before delegation while --model runs cleanly without switching session model.
 const switched=await request({type:'set_model',provider:'acp-fixture',modelId:'thin'});assert.equal(switched.success,true,switched.error);
 const blocked=await request({type:'prompt',message:`/mr-fix-review --commit ${f.first.slice(0,8)}`});assert.equal(blocked.success,true,blocked.error);
 const overridden=await request({type:'prompt',message:`/mr-fix-review --commit ${f.first.slice(0,8)} --model fixture/offline`});assert.equal(overridden.success,true,overridden.error);
 const afterAcp=await request({type:'get_messages'});assert(afterAcp.success);
 const acpReports=afterAcp.data.messages.filter(m=>m.customType==='toolkit-mr-fix-review');
 assert.equal(acpReports.length,5,JSON.stringify(acpReports));
 assert.match(acpReports[3].content,/acp-fixture\/thin.*antigravity-acp/);assert.equal(acpReports[3].details.incomplete,true);
 assert.match(acpReports[4].content,/本地独立审核/);assert.match(acpReports[4].content,/未发现可确认的问题/);
 const stateAfterAcp=await request({type:'get_state'});assert.equal(stateAfterAcp.data.model.provider,'acp-fixture');
 const back=await request({type:'set_model',provider:'fixture',modelId:'offline'});assert.equal(back.success,true,back.error);
 const beforeCancelSnapshots=fs.readFileSync(trace,'utf8').trim().split('\n').length;
 // Cancel an actual toolkit action while glab is still running, not just the mock reviewer.
 f.git('remote','add','origin','git@gitlab.example.test:group/project.git');
 f.cfg.slowList=true;f.save();const running=request({type:'prompt',message:'/mr-fix-review'});
 const marker=f.env.FAKE_GLAB_LOG+'.slow',deadline=Date.now()+10000;
 while(!fs.existsSync(marker)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
 assert(fs.existsSync(marker),'slow toolkit action never started');const pid=Number(fs.readFileSync(marker,'utf8'));
 assert((await request({type:'prompt',message:'/mr-fix-review --cancel'})).success);
 assert((await running).success);
 const final=await request({type:'get_messages'});assert.match(final.data.messages.filter(m=>m.customType==='toolkit-mr-fix-review').at(-1).content,/已取消/);
 assert(!fs.existsSync(f.state+'.lock'));assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
 assert.equal(fs.readFileSync(trace,'utf8').trim().split('\n').length,beforeCancelSnapshots);
});
