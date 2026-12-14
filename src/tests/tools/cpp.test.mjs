import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectRoot } from '../../cli/main.mjs';
import { loadTool } from '../../core/registry.mjs';
import { migrateBuiltinNames } from '../../core/state.mjs';

const oldIds=['cpp-check','cpp-style','cpp-shell-tools'];
const entry=(enabled=true,source='builtin')=>({source,enabled,digest:'a'.repeat(64)});
function fixture(t){
  const parent=path.join(projectRoot,'.local/tests');fs.mkdirSync(parent,{recursive:true,mode:0o700});
  const root=fs.mkdtempSync(path.join(parent,'cpp-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const state=path.join(root,'state.json');
  const env={...process.env,BASH_ENV:'/dev/null'};
  function call(args){
    const jsonArgs=['list','info'].includes(args[0])&&!args.includes('--json')?[...args,'--json']:args;
    const result=spawnSync(process.execPath,[path.join(projectRoot,'toolkit'),'--state',state,...jsonArgs],{cwd:root,env,encoding:'utf8',maxBuffer:4*1024*1024});
    assert.equal(result.error,undefined);return {...JSON.parse(result.stdout),status:result.status};
  }
  const write=value=>fs.writeFileSync(state,JSON.stringify(value,null,2)+'\n');
  return {root,state,env,call,write};
}

test('code module exposes C++ guidance and preserves registration and disable boundaries',t=>{
  const s=fixture(t);s.write({version:1,tools:{}});
  assert.equal(s.call(['info','code']).data.registered,false);
  assert.equal(s.call(['skill','code','--json']).error.code,'UNAVAILABLE');
  assert.equal(s.call(['add','builtin:code']).status,0);
  assert.equal(s.call(['info','code']).data.enabled,false);
  assert.equal(s.call(['enable','code']).status,0);
  const skill=s.call(['skill','code','--json']).data;
  assert.match(skill.content,/^name: code$/m);assert(skill.content.includes('不代表执行'));
  const resources=s.call(['resources','code']).data;assert(resources.includes('scripts/compile-db.py'));
  for(const name of ['style','shell-tools','static-check']){
    const result=s.call(['resource','code',`references/cpp/references/${name}.md`,'--json']);
    assert.equal(result.status,0);assert(result.data.content.length>100);
    assert(!/^name: cpp-(style|shell-tools|check)$/m.test(result.data.content));
  }
  for(const id of [...oldIds,'clang-tidy','cpp-coding']){
    assert.equal(s.call(['info',id]).error.code,'NOT_FOUND');
    assert.equal(s.call(['skill',id,'--json']).error.code,'NOT_FOUND');
    assert.equal(s.call(['add',`builtin:${id}`]).error.code,'NOT_FOUND');
  }
  assert.equal(s.call(['disable','code']).status,0);
  assert.equal(s.call(['resource','code','references/cpp/references/style.md','--json']).error.code,'UNAVAILABLE');
  assert.equal(s.call(['run','code','find-compile-db']).error.code,'UNAVAILABLE');
  assert.equal(s.call(['remove','code','--yes']).status,0);
  assert(fs.existsSync(path.join(projectRoot,'src/tools/code/references/cpp/guide.md')));
});

test('find-compile-db reports exact translation-unit matches without running database commands',t=>{
  const s=fixture(t);assert.equal(s.call(['init','--yes']).status,0);
  const source='src/A/file.cpp', other='src/B/file.cpp', input=path.join(s.root,'lookup.json');
  for(const file of [source,other]){
    fs.mkdirSync(path.dirname(path.join(s.root,file)),{recursive:true});fs.writeFileSync(path.join(s.root,file),'');
  }
  for(const [build,file] of [['a',source],['b',other],['c',source]]){
    const dir=path.join(s.root,'build',build);fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'compile_commands.json'),JSON.stringify([{directory:'../..',file,command:'touch MUST_NOT_RUN'}]));
  }
  const args=['run','code','find-compile-db','--input',input];
  fs.writeFileSync(input,JSON.stringify({source,root:'build'}));
  assert.equal(s.call([...args,'--dry-run']).data.requiresConfirmation,false);
  const found=s.call(args);assert.equal(found.status,0);assert.deepEqual(found.data,['a','c'].map(x=>path.join(s.root,'build',x,'compile_commands.json')));
  assert(!fs.existsSync(path.join(s.root,'MUST_NOT_RUN')));
  fs.writeFileSync(input,JSON.stringify({source,root:'build/b'}));
  const none=s.call(args);assert.equal(none.status,1);assert.equal(none.ok,true);assert.deepEqual(none.data,[]);
  fs.writeFileSync(path.join(s.root,'build/b/compile_commands.json'),'{');
  const invalid=s.call(args);assert.equal(invalid.status,2);assert.equal(invalid.ok,false);assert.match(invalid.stderr,/invalid JSON/);
});

test('project checking actions stay outside the generic C++ module and require confirmation',t=>{
  const s=fixture(t);const bin=path.join(s.root,'bin');fs.mkdirSync(bin);
  const marker=path.join(s.root,'executed');
  fs.writeFileSync(path.join(bin,'fixture-tidy'),`#!/usr/bin/env node\nimport fs from 'node:fs';fs.writeFileSync(${JSON.stringify(marker)},'executed');console.log(JSON.stringify(process.argv.slice(2)));\n`,{mode:0o700});
  s.env.PATH=`${bin}:${process.env.PATH}`;
  assert.equal(s.call(['init','--yes']).status,0);
  const info=s.call(['info','code']).data;
  assert.deepEqual(Object.keys(info.definition.actions),['find-compile-db']);
  for(const action of ['staged','commit','workspace'])assert.equal(s.call(['run','code',action,'--dry-run']).error.code,'ACTION');
  const folder=path.join(s.root,'project-check');fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder,'SKILL.md'),'# Project fixture\n');
  const action=(args,parameters)=>({description:'fixture',program:'fixture-tidy',args,parameters,effect:'execute',output:'text',commands:[],environment:[],timeoutMs:60000,exitCodes:{'0':'success'}});
  const platform={type:'string',required:true,flag:'--platform',enum:['linux','windows']};
  fs.writeFileSync(path.join(folder,'tool.json'),JSON.stringify({version:1,id:'project-check',description:'fixture',skill:'SKILL.md',resources:['SKILL.md'],requires:[],manualOnly:false,actions:{
    staged:action(['--staged'],{platform}),commit:action([],{platform,commit:{type:'string',required:true,flag:'--commit'},base:{type:'string',required:false,flag:'--base'}}),
  }}));
  assert.equal(s.call(['add',folder]).status,0);
  const digest=s.call(['info','project-check']).data.digest;
  assert.equal(s.call(['enable','project-check','--trust',digest]).status,0);
  const input=path.join(s.root,'input.json');
  for(const [action,value,argv] of [
    ['staged',{platform:'linux'},['--staged','--platform','linux']],
    ['commit',{platform:'windows',commit:'abc123',base:'def456'},['--platform','windows','--commit','abc123','--base','def456']],
  ]){
    fs.writeFileSync(input,JSON.stringify(value));const args=['run','project-check',action,'--input',input];
    const plan=s.call([...args,'--dry-run']);assert.equal(plan.status,0);
    assert.deepEqual(plan.data.args,argv);assert.equal(plan.data.effect,'execute');assert.equal(plan.data.requiresConfirmation,true);
    assert.equal(s.call(args).error.code,'CONFIRMATION');assert(!fs.existsSync(marker));
    const result=s.call([...args,'--confirm',plan.data.confirmation]);assert.equal(result.status,0);
    assert.deepEqual(JSON.parse(result.stdout),argv);assert(fs.existsSync(marker));fs.unlinkSync(marker);
  }
});

test('C++ merge never inherits enablement/trust from mixed, partial or legacy registrations',()=>{
  const current=loadTool(path.join(projectRoot,'src/tools/code')).digest;
  for(let subset=1;subset<8;subset++)for(let enabled=0;enabled<8;enabled++){
    const tools={'plan-review':entry(false)};
    for(let i=0;i<3;i++)if(subset&(1<<i))tools[oldIds[i]]=entry(!!(enabled&(1<<i)));
    const state={version:1,tools};const before=structuredClone(state);const result=migrateBuiltinNames(state);
    assert.deepEqual(state,before);
    assert.deepEqual(Object.keys(result.state.tools).sort(),['code','plan-review']);
    assert.deepEqual(result.state.tools['plan-review'],entry(false));
    const merged=result.state.tools.code;assert.equal(merged.source,'builtin');assert.equal(merged.enabled,false);
    assert.notEqual(merged.digest,current);assert.notEqual(merged.digest,entry().digest);
    assert.deepEqual(result.merged,[{from:oldIds.filter((_,i)=>subset&(1<<i)),to:'cpp-coding'},{from:['cpp-coding'],to:'code'}]);
    assert.deepEqual(migrateBuiltinNames(result.state),{state:result.state,renamed:[],merged:[]});
  }
  const external={version:1,tools:{'cpp-style':entry(false,'/external/style')}};
  assert.deepEqual(migrateBuiltinNames(external),{state:{...external,version:2},renamed:[],merged:[]});
  assert(!migrateBuiltinNames({version:1,tools:{}}).state.tools.code);
  const legacy=migrateBuiltinNames({version:1,tools:{'clang-tidy':entry()}});
  assert.deepEqual(legacy.merged,[{from:['clang-tidy'],to:'cpp-coding'},{from:['cpp-coding'],to:'code'}]);assert.equal(legacy.state.tools.code.enabled,false);
});

test('CLI merge is explicit, atomic and idempotent, and requires explicit enablement',t=>{
  const s=fixture(t);s.write({version:1,tools:{'cpp-check':entry(),'cpp-style':entry(false)}});
  const before=fs.readFileSync(s.state);
  assert.equal(s.call(['list']).status,1);assert.deepEqual(fs.readFileSync(s.state),before);
  assert.equal(s.call(['migrate-names']).error.code,'CONFIRMATION');assert.deepEqual(fs.readFileSync(s.state),before);
  assert.equal(s.call(['migrate-names','--yes']).status,0);
  const info=s.call(['info','code']).data;assert.equal(info.enabled,false);assert.equal(info.available,false);
  assert.equal(s.call(['skill','code','--json']).error.code,'UNAVAILABLE');
  const bytes=fs.readFileSync(s.state),mtime=fs.statSync(s.state,{bigint:true}).mtimeNs;
  assert.deepEqual(s.call(['migrate-names','--yes']).data.merged,[]);
  assert.deepEqual(fs.readFileSync(s.state),bytes);assert.equal(fs.statSync(s.state,{bigint:true}).mtimeNs,mtime);
  assert.equal(s.call(['enable','code']).status,0);
  assert.equal(s.call(['skill','code','--json']).data.id,'code');
  for(const tools of [
    {'cpp-style':entry(),'cpp-coding':entry()},
    {'cpp-style':entry(),'cpp-coding':entry(false,'/external/conflict')},
    {'clang-tidy':entry(),'cpp-check':entry()},
  ]){
    s.write({version:1,tools});const bytes=fs.readFileSync(s.state);
    assert.equal(s.call(['migrate-names','--yes']).error.code,'CONFLICT');assert.deepEqual(fs.readFileSync(s.state),bytes);
  }
});

test('external dependencies on removed C++ IDs block migration instead of being silently rewritten',t=>{
  const s=fixture(t),folder=path.join(s.root,'dependent');fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder,'SKILL.md'),'# Fixture\n');
  fs.writeFileSync(path.join(folder,'tool.json'),JSON.stringify({version:1,id:'dependent',description:'fixture',skill:'SKILL.md',resources:['SKILL.md'],requires:['cpp-style'],manualOnly:false,actions:{}}));
  s.write({version:1,tools:{'cpp-style':entry(),dependent:{source:folder,enabled:true,digest:loadTool(folder).digest}}});
  const before=fs.readFileSync(s.state);
  assert.equal(s.call(['migrate-names','--yes']).error.code,'REGISTRY');assert.deepEqual(fs.readFileSync(s.state),before);
});

test('coding flow and references retain review-only boundaries without expanding development',()=>{
  const text=file=>fs.readFileSync(path.join(projectRoot,file),'utf8');
  const main=text('src/tools/code/references/cpp/guide.md');
  for(const phrase of ['目标项目规范及已启用的项目适配','code review','不自动调用 `development`','不包含部署','本模块没有 `staged`、`commit` 或 `workspace`','仅要求检查'])assert(main.includes(phrase),phrase);
  const style=text('src/tools/code/references/cpp/references/style.md');
  assert(style.includes('项目特例由项目适配提供'));
  assert(style.includes('目标项目的明确规范及相关代码的既有风格'));
  assert(style.includes('没有适用项目约定时的个人默认值'));
  assert(!fs.existsSync(path.join(projectRoot,'src/tools/code/references/cpp/references/example-app.md')));
  const review=text('src/tools/code/references/review/guide.md');assert(review.includes('不提交、推送或发布 MR 评论'));
  for(const id of ['development/SKILL','mr/references/review/guide','mr/references/comments/guide','mr/references/description/guide']){
    const caller=text(`src/tools/${id}.md`);
    assert(caller.includes('toolkit resource code references/cpp/references/style.md'),id);
    assert(caller.includes('toolkit resource code references/cpp/references/shell-tools.md'),id);
    assert(!caller.includes('toolkit skill cpp-coding'),id);
  }
});
