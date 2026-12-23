import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { projectRoot } from '../../cli/main.mjs';
import { loadTool, registry, findTool } from '../../core/registry.mjs';

test('enabled built-ins follow source changes while disabled, unregistered and external tools retain their boundaries',t=>{
  const parent=path.join(projectRoot,'.local/tests');fs.mkdirSync(parent,{recursive:true,mode:0o700});
  const root=fs.mkdtempSync(path.join(parent,'trust-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  function tool(folder,id,requires=[]){
    fs.mkdirSync(folder);fs.writeFileSync(path.join(folder,'SKILL.md'),'# Original\n');
    fs.writeFileSync(path.join(folder,'tool.json'),JSON.stringify({version:1,id,description:'fixture',skill:'SKILL.md',resources:['SKILL.md'],requires,manualOnly:false,actions:{}}));
    return loadTool(folder).digest;
  }
  const builtin=path.join(root,'builtin'),dependent=path.join(root,'dependent'),disabled=path.join(root,'disabled'),unregistered=path.join(root,'unregistered'),external=path.join(root,'.external');
  const state={version:1,tools:{
    builtin:{source:'builtin',enabled:true,digest:tool(builtin,'builtin')},
    dependent:{source:'builtin',enabled:true,digest:tool(dependent,'dependent',['builtin'])},
    disabled:{source:'builtin',enabled:false,digest:tool(disabled,'disabled')},
    external:{source:external,enabled:true,digest:tool(external,'external')},
  }};
  tool(unregistered,'unregistered');const before=structuredClone(state);
  fs.appendFileSync(path.join(builtin,'SKILL.md'),'Updated\n');
  fs.appendFileSync(path.join(disabled,'SKILL.md'),'Updated\n');
  fs.appendFileSync(path.join(external,'SKILL.md'),'Updated\n');
  const view=registry(root,state);
  assert.equal(view.reason('builtin'),null);assert.equal(view.reason('dependent'),null);
  assert.equal(view.reason('disabled'),'Disabled');assert.match(view.reason('unregistered'),/Not registered/);
  assert.match(view.reason('external'),/Source changed/);assert.deepEqual(state,before);
});

test('entry declarations must name a declared Markdown resource and a valid title', t => {
  const parent = path.join(projectRoot, '.local/tests'); fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const root = fs.mkdtempSync(path.join(parent, 'entries-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'SKILL.md'), '# Parent\n');
  fs.writeFileSync(path.join(root, 'guide.md'), '# Entry\n');
  const definition = { version: 1, id: 'fixture', description: 'fixture', skill: 'SKILL.md', resources: ['SKILL.md', 'guide.md'], requires: [], manualOnly: false, actions: {} };
  const load = changes => {
    fs.writeFileSync(path.join(root, 'tool.json'), JSON.stringify({ ...definition, ...changes }));
    return loadTool(root);
  };
  assert.equal(load({ entries: { check: { title: 'Check', resource: 'guide.md' } } }).definition.entries.check.resource, 'guide.md');
  for (const changes of [
    { skill: null, entries: { check: { title: 'Check', resource: 'guide.md' } } },
    { entries: [] },
    { entries: { 'Bad': { title: 'Check', resource: 'guide.md' } } },
    { entries: { check: { title: '', resource: 'guide.md' } } },
    { entries: { check: { title: 'Check', resource: '../guide.md' } } },
    { entries: { check: { title: 'Check', resource: 'missing.md' } } },
    { entries: { check: { title: 'Check', resource: 'guide.md', extra: true } } },
  ]) assert.throws(() => load(changes), error => error.code === 'INVALID');
});

test('shared dependency DAGs resolve once per view; cycles and name conflicts fail closed',t=>{
  const parent=path.join(projectRoot,'.local/tests');fs.mkdirSync(parent,{recursive:true,mode:0o700});
  const root=fs.mkdtempSync(path.join(parent,'graph-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const state={version:1,tools:{}};
  for(let i=0;i<20;i++){
    const id=`node-${i}`, folder=path.join(root,id);fs.mkdirSync(folder);
    const definition={version:1,id,description:'graph fixture',skill:null,resources:['README.md'],requires:[...(i>0?[`node-${i-1}`]:[]),...(i>1?[`node-${i-2}`]:[])],manualOnly:false,actions:{}};
    fs.writeFileSync(path.join(folder,'README.md'),'Graph fixture resource');
    fs.writeFileSync(path.join(folder,'tool.json'),JSON.stringify(definition));
    state.tools[id]={source:'builtin',enabled:true,digest:loadTool(folder).digest};
  }
  const valid=registry(root,state);assert.deepEqual(valid.diagnostics,[]);
  for(const id of valid.tools.keys()) assert.equal(valid.reason(id),null);
  const file=path.join(root,'node-0/tool.json');const changed=JSON.parse(fs.readFileSync(file,'utf8'));
  changed.requires=['node-19'];fs.writeFileSync(file,JSON.stringify(changed));
  const cycle=registry(root,state);assert(cycle.diagnostics.some(item=>item.message.includes('cycle')));
  assert.throws(()=>findTool(cycle,'node-19',true),error=>error.code==='UNAVAILABLE');
  changed.requires=[];fs.writeFileSync(file,JSON.stringify(changed));
  const external=path.join(root,'.external');fs.cpSync(path.join(root,'node-19'),external,{recursive:true});
  const conflict=registry(root,{version:1,tools:{'node-19':{source:external,enabled:true,digest:loadTool(external).digest}}});
  assert(conflict.diagnostics.some(item=>item.code==='CONFLICT'));
  assert.throws(()=>findTool(conflict,'node-19'),error=>error.code==='CONFLICT');
});

test('reserved CLI commands including doctor cannot be module IDs', t => {
  const parent = path.join(projectRoot, '.local/tests'); fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const root = fs.mkdtempSync(path.join(parent, 'reserved-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const id of ['doctor', 'run', 'help']) {
    const folder = path.join(root, id); fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'tool.json'), JSON.stringify({
      version: 1, id, description: 'fixture', skill: null, resources: ['README.md'], requires: [], manualOnly: false, actions: {}
    }));
    fs.writeFileSync(path.join(folder, 'README.md'), 'fixture');
    assert.throws(() => loadTool(folder), error => error.code === 'INVALID', id);
  }
});
