import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { projectRoot } from '../../cli/main.mjs';
import { resolveState, saveState, readState } from '../../core/state.mjs';

function fixture(t){
  const parent=path.join(projectRoot,'.local','tests');fs.mkdirSync(parent,{recursive:true,mode:0o700});
  const root=fs.mkdtempSync(path.join(parent,'state-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=path.join(root,'state.json');saveState(file,{version:1,tools:{}});
  return {root,file};
}
test('CLI and Pi resolve one state with explicit overrides and reject invalid adapter configuration',t=>{
  const {root}=fixture(t), previous=process.env.TOOLKIT_STATE;
  t.after(()=>{if(previous===undefined) delete process.env.TOOLKIT_STATE; else process.env.TOOLKIT_STATE=previous;});
  delete process.env.TOOLKIT_STATE;
  const local=path.join(root,'.local'), config=path.join(local,'pi-adapter.json');
  assert.equal(resolveState(root,root),path.join(local,'toolkit-state.json'));
  fs.mkdirSync(local);const selected=path.join(root,'pi.json');
  fs.writeFileSync(config,JSON.stringify({stateFile:selected}));
  assert.equal(resolveState(root,root),selected);
  process.env.TOOLKIT_STATE='relative.json';
  assert.equal(resolveState(root,root),path.join(root,'relative.json'));
  assert.equal(resolveState(root,root,'explicit.json'),path.join(root,'explicit.json'));
  process.env.TOOLKIT_STATE='';
  assert.throws(()=>resolveState(root,root),error=>error.code==='STATE');
  assert.equal(resolveState(root,root,'explicit.json'),path.join(root,'explicit.json'));
  delete process.env.TOOLKIT_STATE;
  for(const invalid of ['not json',JSON.stringify({stateFile:'relative'}),JSON.stringify({stateFile:selected,extra:true})]){
    fs.writeFileSync(config,invalid);
    assert.throws(()=>resolveState(root,root),error=>error.code==='STATE'&&!error.message.includes(invalid));
  }
  fs.unlinkSync(config);fs.symlinkSync(selected,config);
  assert.throws(()=>resolveState(root,root),error=>error.code==='STATE');
});

test('failure before replacement preserves state and removes temporary files',t=>{
  const {root,file}=fixture(t);const before=fs.readFileSync(file);
  t.mock.method(fs,'fsyncSync',()=>{throw Object.assign(new Error('disk failure'),{code:'EIO'});});
  assert.throws(()=>saveState(file,{version:1,tools:{changed:{source:'builtin',enabled:false,digest:'b'.repeat(64)}}}),/disk failure/);
  assert.deepEqual(fs.readFileSync(file),before);assert.deepEqual(fs.readdirSync(root),['state.json']);
});
test('state size and registration limits are checked before replacing readable configuration',t=>{
  const {file}=fixture(t); const before=fs.readFileSync(file);
  const entry={source:'builtin',enabled:false,digest:'a'.repeat(64)};
  const tooMany={version:1,tools:Object.fromEntries(Array.from({length:513},(_,i)=>[`tool-${i}`,entry]))};
  assert.throws(()=>saveState(file,tooMany),/512/);
  assert.throws(()=>saveState(file,{version:1,tools:{example:{...entry,source:'/'+ 'x'.repeat(1024*1024)}}}),/1 MiB/);
  assert.deepEqual(fs.readFileSync(file),before);
});

test('failure after replacement explicitly reports unknown durability, not an unchanged state',t=>{
  const {root,file}=fixture(t);const sync=fs.fsyncSync;let calls=0;
  t.mock.method(fs,'fsyncSync',fd=>{if(++calls===2)throw Object.assign(new Error('directory failure'),{code:'EIO'});return sync(fd);});
  const next={version:1,tools:{example:{source:'builtin',enabled:false,digest:'a'.repeat(64)}}};
  assert.throws(()=>saveState(file,next),error=>error.code==='STATE_WRITE'&&error.details.outcome==='unknown');
  assert.deepEqual(readState(file),next);assert.deepEqual(fs.readdirSync(root),['state.json']);
  assert.equal(fs.statSync(file).mode&0o777,0o600);
});
