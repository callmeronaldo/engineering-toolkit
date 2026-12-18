import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectRoot } from '../../cli/main.mjs';
import { registry, findTool, loadTool } from '../../core/registry.mjs';
import { migrateBuiltinNames } from '../../core/state.mjs';

const catalog = [
  ['archive','archive','Archive'],
  ['cpp-check','code','Code'],
  ['dev-workflow','development','Development and Debugging'],
  ['git-commit-message','git','Git'],
  ['gitlab-query','gitlab','GitLab'],
  ['mr-comments-review','mr','Merge Requests'],
  ['plan-review','plan-review','Plan Review'],
  ['redmine','redmine','Redmine'],
  ['personal-work','personal-work','Personal Work'],
  ['test-workflow','api-test','API Testing'],
  ['skill-maintainer','skill-maintenance','Skill Maintenance'],
];
const entry = (enabled = true, source = 'builtin') => ({ source, enabled, digest: 'a'.repeat(64) });
function fixture(t) {
  const parent = path.join(projectRoot,'.local/tests'); fs.mkdirSync(parent,{recursive:true,mode:0o700});
  const root = fs.mkdtempSync(path.join(parent,'names-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const stateFile = path.join(root,'state.json');
  function call(args, state = stateFile, executable = path.join(projectRoot,'toolkit')) {
    const jsonArgs = ['list','info'].includes(args[0]) && !args.includes('--json') ? [...args,'--json'] : args;
    const result = spawnSync(process.execPath,[executable,'--state',state,...jsonArgs],{cwd:root,encoding:'utf8',maxBuffer:4*1024*1024});
    assert.equal(result.error,undefined); assert.equal(result.signal,null,result.stderr);
    return { ...result, body:JSON.parse(result.stdout) };
  }
  function write(state) { fs.writeFileSync(stateFile,JSON.stringify(state,null,2)+'\n',{mode:0o600}); }
  function external(id, extra = {}) {
    const folder = path.join(root,id); fs.mkdirSync(folder);
    const definition = {version:1,id,description:'offline fixture',skill:'SKILL.md',resources:['SKILL.md'],requires:[],manualOnly:false,actions:{},...extra};
    fs.writeFileSync(path.join(folder,'SKILL.md'),'# Fixture\n');
    fs.writeFileSync(path.join(folder,'tool.json'),JSON.stringify(definition));
    return {folder,definition};
  }
  return {root,stateFile,call,write,external};
}

test('11 modules have one exact CLI ID each; old names and automatic prefixes are rejected',t=>{
  const s=fixture(t);assert.equal(s.call(['init','--yes']).status,0);
  const state=JSON.parse(fs.readFileSync(s.stateFile));const view=registry(path.join(projectRoot,'src/tools'),state);
  assert.deepEqual(view.diagnostics,[]);
  assert.deepEqual([...view.tools.keys()].sort(),catalog.map(row=>row[1]).sort());
  for(const [old,id,title] of catalog){
    const tool=findTool(view,id,true);assert.equal(tool.definition.title,title);
    assert.equal(Object.hasOwn(tool.definition,'aliases'),false);
    for(const rejected of new Set([...(old===id?[]:[old]),`example-app-${old}`,`example-app-${id}`])) {
      assert.throws(()=>findTool(view,rejected,true),error=>error.code==='NOT_FOUND',rejected);
    }
  }
  const listed=s.call(['list']).body.data.tools;
  for(const [,id,title] of catalog)assert.equal(listed.find(tool=>tool.id===id).title,title);
  assert(listed.every(tool=>!Object.hasOwn(tool,'aliases')));
  for(const name of ['mr-comments-review','example-app-mr-comments','review-fix','redmine-reply','redmine-test-plan','redmine-reply-writer','git-commit','git-rebase','gitlab-query','gitlab-comment','cpp-coding','code-review','code-understanding','codebase-guide','mr-review','mr-comments','mr-description','log-query','timesheet','work-summary']){
    for(const args of [['info',name],['skill',name,'--json'],['resources',name],['resource',name,'SKILL.md','--json'],['run',name,'missing','--dry-run'],['enable',name],['disable',name],['remove',name,'--yes'],['add',`builtin:${name}`]]) {
      assert.equal(s.call(args).body.error.code,'NOT_FOUND',args.join(' '));
    }
  }
  const skill=s.call(['skill','mr','--json']).body.data;
  assert.equal(skill.id,'mr');assert.equal(skill.title,'Merge Requests');
  assert.equal(s.call(['resource','code','references/cpp.md','--json']).status,0);
  assert.equal(s.call(['run','git-commit-message','status','--dry-run']).body.error.code,'NOT_FOUND');
  assert.equal(s.call(['run','git','status','--dry-run']).status,0);
  assert.equal(s.call(['remove','development','--yes']).status,0);
  assert.equal(s.call(['add','builtin:development']).status,0);
  assert.equal(s.call(['info','development']).body.data.enabled,false);
});

test('state migration preserves disabled/removed/external registrations and does not grant trust',()=>{
  const state={version:1,tools:{'code-review':entry(false),'dev-workflow':entry(),'plan-review':entry(),'timesheet-workflow':entry(false,'/external/tool')}};
  const before=structuredClone(state);const result=migrateBuiltinNames(state);
  assert.deepEqual(state,before);
  assert.deepEqual(result.renamed,[{from:'dev-workflow',to:'development'}]);
  assert.equal(result.state.tools.code.enabled,false);
  assert.deepEqual(result.state.tools.development,entry(false));
  assert.deepEqual(result.state.tools['plan-review'],entry());
  assert.deepEqual(result.state.tools['timesheet-workflow'],entry(false,'/external/tool'));
  assert.deepEqual(result.merged,[{from:['code-review'],to:'code'}]);
  assert(!Object.hasOwn(result.state.tools,'work-summary'));
  assert.deepEqual(migrateBuiltinNames(result.state),{state:result.state,renamed:[],merged:[]});
});

test('Redmine merge removes old built-in registrations without trusting new write capabilities',t=>{
  const s=fixture(t);
  const state={version:1,tools:{redmine:entry(),'redmine-reply':entry(),'redmine-test-plan':entry(false),'redmine-reply-writer':entry(),'plan-review':entry(false)}};
  s.write(state);
  const before=fs.readFileSync(s.stateFile);
  assert.equal(s.call(['list']).status,1);
  assert.deepEqual(fs.readFileSync(s.stateFile),before);
  assert.equal(s.call(['migrate-names']).body.error.code,'CONFIRMATION');
  const result=s.call(['migrate-names','--yes']);assert.equal(result.status,0);
  assert.deepEqual(result.body.data.merged,[{from:['redmine-reply-writer','redmine-reply','redmine-test-plan'],to:'redmine'}]);
  const migrated=JSON.parse(fs.readFileSync(s.stateFile));
  assert.deepEqual(Object.keys(migrated.tools).sort(),['plan-review','redmine']);
  assert.equal(migrated.tools.redmine.enabled,false);
  assert.equal(migrated.tools.redmine.source,'builtin');
  assert.notEqual(migrated.tools.redmine.digest,state.tools.redmine.digest);
  assert.notEqual(migrated.tools.redmine.digest,s.call(['info','redmine']).body.data.digest);
  assert.deepEqual(migrated.tools['plan-review'],state.tools['plan-review']);
  assert.equal(s.call(['skill','redmine','--json']).body.error.code,'UNAVAILABLE');
  assert.deepEqual(s.call(['migrate-names','--yes']).body.data.merged,[]);
  assert.deepEqual(migrateBuiltinNames(migrated),{state:migrated,renamed:[],merged:[]});
  const external={version:1,tools:{'redmine-reply':entry(true,'/external/reply')}};
  assert.deepEqual(migrateBuiltinNames(external),{state:{...external,version:2},renamed:[],merged:[]});
  assert.equal(migrateBuiltinNames({version:1,tools:{'redmine-test-plan':entry()}}).state.tools.redmine.enabled,false);
  assert.throws(()=>migrateBuiltinNames({version:1,tools:{redmine:entry(true,'/external/redmine'),'redmine-reply':entry()}}),error=>error.code==='CONFLICT');
  const digest=s.call(['info','redmine']).body.data.digest;
  assert.equal(s.call(['enable','redmine','--trust',digest]).status,0);
  for (const [previous, current] of [['issue-reply','draft-reply'], ['test-plan','create-plan'], ['issue-analysis','analyze-issue']]) {
    assert.equal(s.call(['resource','redmine',`references/${current}.md`,'--json']).status,0);
    assert.equal(s.call(['skill','redmine',previous,'--json']).body.error.code,'RESOURCE');
    assert.equal(s.call(['skill','redmine',current,'--json']).body.data.entry, current);
  }
});

test('externalized knowledge needs explicit removal; migration never substitutes code or trusts an adapter', t => {
  const s = fixture(t);
  for (const id of ['codebase-knowledge', 'codebase-guide']) {
    s.write({ version: 1, tools: { [id]: entry(id === 'codebase-guide'), 'dev-workflow': entry() } });
    const before = fs.readFileSync(s.stateFile);
    const diagnostic = s.call(['list']).body.data.diagnostics.find(item => item.id === id);
    assert.match(diagnostic.message, /external.*codebase-guide/i);
    const result = s.call(['migrate-names', '--yes']);
    assert.equal(result.body.error.code, 'CONFLICT');
    assert(result.body.error.message.includes(`remove ${id} --yes`));
    assert.deepEqual(fs.readFileSync(s.stateFile), before);
    assert.equal(s.call(['remove', id, '--yes']).status, 0);
    assert.equal(s.call(['migrate-names', '--yes']).status, 0);
    assert.deepEqual(JSON.parse(fs.readFileSync(s.stateFile)).tools, { development: entry(false) });
  }
  const guide = s.external('codebase-guide');
  assert.equal(s.call(['add', guide.folder]).status, 0);
  assert.equal(s.call(['migrate-names', '--yes']).status, 0);
  const info = s.call(['info', 'codebase-guide']).body.data;
  assert.equal(info.source, guide.folder);
  assert.equal(info.enabled, false);
});

test('old state requires explicit migration and enablement; reads and repeat migration do not rewrite it',t=>{
  const s=fixture(t);s.write({version:1,tools:{'code-review':entry(false),'dev-workflow':entry()}});
  const before=fs.readFileSync(s.stateFile);
  const listed=s.call(['list']);assert.equal(listed.status,1);assert(listed.body.data.diagnostics.some(item=>item.message.includes('migrate-names')));
  assert.deepEqual(fs.readFileSync(s.stateFile),before);
  assert.equal(s.call(['migrate-names']).body.error.code,'CONFIRMATION');assert.deepEqual(fs.readFileSync(s.stateFile),before);
  assert.equal(s.call(['migrate-names','--yes']).status,0);
  let state=JSON.parse(fs.readFileSync(s.stateFile));assert.equal(state.tools.code.enabled,false);assert.deepEqual(state.tools.development,entry(false));
  assert.equal(s.call(['skill','dev-workflow','--json']).body.error.code,'NOT_FOUND');
  assert.equal(s.call(['skill','development','--json']).body.error.code,'UNAVAILABLE');
  const bytes=fs.readFileSync(s.stateFile);const mtime=fs.statSync(s.stateFile,{bigint:true}).mtimeNs;
  assert.deepEqual(s.call(['migrate-names','--yes']).body.data.renamed,[]);
  assert.deepEqual(fs.readFileSync(s.stateFile),bytes);assert.equal(fs.statSync(s.stateFile,{bigint:true}).mtimeNs,mtime);
  assert.equal(s.call(['enable','development']).status,0);
  assert.equal(s.call(['skill','development','--json']).body.data.id,'development');
  state=JSON.parse(fs.readFileSync(s.stateFile));assert.equal(state.tools.code.enabled,false);assert(!state.tools['work-summary']);
});

test('migration refuses collisions, missing state and an active lock without partial changes',t=>{
  const s=fixture(t);assert.equal(s.call(['migrate-names','--yes']).body.error.code,'STATE');assert(!fs.existsSync(s.stateFile));
  s.write({version:1,tools:{'clang-tidy':entry(),'dev-workflow':entry(),development:entry(false,'/external/occupied')}});
  const before=fs.readFileSync(s.stateFile);
  assert.equal(s.call(['migrate-names','--yes']).body.error.code,'CONFLICT');assert.deepEqual(fs.readFileSync(s.stateFile),before);
  fs.mkdirSync(`${s.stateFile}.lock`);
  assert.equal(s.call(['migrate-names','--yes']).body.error.code,'BUSY');assert.deepEqual(fs.readFileSync(s.stateFile),before);
});

test('dependencies require exact IDs and retain disable/remove protection',t=>{
  const s=fixture(t);s.call(['init','--yes']);
  const invalid=s.external('legacy-dependent',{requires:['example-app-codebase-knowledge']});
  assert.equal(s.call(['add',invalid.folder]).body.error.code,'REGISTRY');
  const plugin=s.external('dependent',{requires:['code']});
  assert.equal(s.call(['add',plugin.folder]).status,0);
  const digest=s.call(['info','dependent']).body.data.digest;
  assert.equal(s.call(['enable','dependent','--trust',digest]).status,0);
  assert.equal(s.call(['info','dependent']).body.data.available,true);
  assert.equal(s.call(['disable','code']).body.error.code,'DEPENDENCY');
  assert.equal(s.call(['remove','code','--yes']).body.error.code,'DEPENDENCY');
  assert.equal(s.call(['disable','dependent']).status,0);assert.equal(s.call(['disable','code']).status,0);
  assert.equal(s.call(['enable','dependent','--trust',digest]).body.error.code,'DEPENDENCY');
  const cycle=s.external('cycle',{requires:['cycle']});
  assert.equal(s.call(['add',cycle.folder]).body.error.code,'INVALID');
});

test('display titles are validated without requiring changes to old external manifests',t=>{
  const s=fixture(t);const plugin=s.external('external');
  assert.equal(s.call(['add',plugin.folder]).status,0);assert.equal(s.call(['info','external']).body.data.title,'external');
  for(const title of ['', '  ', 1, 'bad\nlabel', 'x'.repeat(81)]){
    fs.writeFileSync(path.join(plugin.folder,'tool.json'),JSON.stringify({...plugin.definition,title}));
    assert.throws(()=>loadTool(plugin.folder),error=>error.code==='INVALID');
  }
});

test('a moved package migrates old state keys but accepts only current IDs relative to its new root',t=>{
  const s=fixture(t);const relocated=path.join(s.root,'relocated');fs.mkdirSync(relocated);
  for(const name of ['src','toolkit','package.json'])fs.cpSync(path.join(projectRoot,name),path.join(relocated,name),{recursive:true});
  const state=path.join(relocated,'state.json');const executable=path.join(relocated,'toolkit');
  fs.writeFileSync(state,JSON.stringify({version:1,tools:{'code-review':entry(false)}}));
  assert.equal(s.call(['migrate-names','--yes'],state,executable).status,0);
  assert.equal(s.call(['info','code-review'],state,executable).body.error.code,'NOT_FOUND');
  const info=s.call(['info','code'],state,executable).body.data;
  assert(info.root.startsWith(relocated+path.sep));assert.equal(info.enabled,false);
  assert.equal(s.call(['enable','code','--trust',info.digest],state,executable).status,0);
  const skill=s.call(['skill','code','--json'],state,executable).body.data;
  assert(skill.baseDir.startsWith(relocated+path.sep));assert.equal(skill.id,'code');
  assert.equal(s.call(['resource','code','references/cpp.md','--json'],state,executable).status,0);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(state)).tools).length,1);
});
