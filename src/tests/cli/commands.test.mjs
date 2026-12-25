import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import { once } from 'node:events';
import { projectRoot } from '../../cli/main.mjs';
import { loadTool } from '../../core/registry.mjs';
import { prepare } from '../../core/run.mjs';

const executable = path.join(projectRoot, 'toolkit');
const temporaryRoot = path.join(projectRoot, '.local', 'tests');
fs.mkdirSync(temporaryRoot, { recursive: true, mode: 0o700 });
function setup(t) {
  const root = fs.mkdtempSync(path.join(temporaryRoot, 'cli-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const state = path.join(root, 'state.json');
  const env = { ...process.env, TOOLKIT_STATE: state, TMPDIR: root, PYTHONDONTWRITEBYTECODE: '1' };
  function raw(args, extra = {}) {
    const result = spawnSync(process.execPath, [executable, ...args], { cwd: root, env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, ...extra });
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null, result.stderr);
    return result;
  }
  function invoke(args, extra = {}) {
    const jsonArgs = ['list', 'info'].includes(args[0]) && !args.includes('--json') ? [...args, '--json'] : args;
    const result = raw(jsonArgs, extra);
    const output = JSON.parse(result.stdout);
    return { ...result, output, data: output.data };
  }
  function writeInput(value) { const file = path.join(root, 'input.json'); fs.writeFileSync(file, JSON.stringify(value)); return file; }
  function plugin(id = 'sample', overrides = {}) {
    const folder = path.join(root, id);
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'SKILL.md'), '# Fixture\n');
    fs.writeFileSync(path.join(folder, 'script.mjs'), 'console.log(JSON.stringify({args:process.argv.slice(2)}));\n');
    const definition = { version: 1, id, description: 'offline fixture', skill: 'SKILL.md', resources: ['SKILL.md','script.mjs'], requires: [], manualOnly: false,
      actions: { echo: { description: 'echo', program: 'node', script: 'script.mjs', args: [], parameters: { text: { type: 'string', required: true, position: 0 } }, effect: 'read', output: 'json', exitCodes: { 0:'success' }, commands: [], environment: [], timeoutMs: 10000 } }, ...overrides };
    fs.writeFileSync(path.join(folder, 'tool.json'), JSON.stringify(definition));
    return { folder, definition, save: () => fs.writeFileSync(path.join(folder, 'tool.json'), JSON.stringify(definition)) };
  }
  function register(p) {
    assert.equal(invoke(['add', p.folder]).status, 0);
    const digest = invoke(['info', p.definition.id]).data.digest;
    assert.equal(invoke(['enable', p.definition.id, '--trust', digest]).status, 0);
  }
  return { root, state, env, raw, invoke, writeInput, plugin, register };
}

test('first use is non-mutating; explicit init enables exactly 10 complete skill/resource sets', t => {
  const s = setup(t);
  const first = s.invoke(['list']);
  assert.equal(first.data.tools.length, 11);
  assert(first.data.tools.every(tool => !tool.available));
  assert(!fs.existsSync(s.state));
  assert.equal(s.invoke(['init']).output.error.code, 'CONFIRMATION');
  assert.equal(s.invoke(['init','--yes']).status, 0);
  assert.equal(s.invoke(['init','--yes']).output.error.code, 'STATE');
  for (const tool of s.invoke(['list']).data.tools) {
    assert.equal(tool.available, true, tool.id);
    const skill = s.invoke(['skill',tool.id,'--json']);
    assert.equal(skill.status, 0, JSON.stringify(skill.output));
    assert(skill.data.content.includes('不代表执行'));
    assert(!skill.data.content.startsWith('---\n'));
    assert(!/^name: /m.test(skill.data.content));
    assert.equal(skill.data.toolkitPath, executable);
    assert.equal(skill.data.stateFile, s.state);
    assert(skill.data.content.includes(JSON.stringify(s.state)));
    assert.equal(path.basename(skill.data.baseDir), tool.id);
    assert.equal(s.invoke(['resource',tool.id,`example-app-${tool.id}/SKILL.md`]).output.error.code, 'RESOURCE');
    assert.equal(s.invoke(['resource',tool.id,'SKILL.md','--json']).status, 0);
    const resources = s.invoke(['resources',tool.id]).data;
    assert(resources.includes('SKILL.md'));
    for (const resource of resources) assert.equal(s.invoke(['resource',tool.id,resource,'--json']).status, 0, resource);
  }
  const manual = s.invoke(['resource','mr','references/description.md','--json']).data;
  assert(manual.content.includes('仅用于用户明确指定的 MR 描述任务'));
  assert(manual.content.includes('不继承旧原生命令的默认写入语义'));
  const understanding = s.invoke(['resource','code','references/understanding.md','--json']).data;
  assert(understanding.content.includes('仅在用户明确要求'));
  assert.equal(s.invoke(['skill','code-understanding-zh','--json']).output.error.code, 'NOT_FOUND');
});

test('list is concise while info preserves details for unavailable tools', t => {
  const s = setup(t);
  const listed = s.invoke(['list']).data.tools.find(tool => tool.id === 'code');
  assert.deepEqual(Object.keys(listed), ['id', 'title', 'registered', 'enabled', 'available', 'reason']);
  const info = s.invoke(['info','code']).data;
  assert.deepEqual(listed, { id: info.id, title: info.title, registered: false, enabled: false, available: false, reason: 'Not registered (new or removed)' });
  assert.equal(info.skill, 'SKILL.md');
  assert.equal(info.manualOnly, false);
  assert.equal(info.id, 'code');
  assert.equal(info.definition.actions['find-compile-db'].effect, 'read');
  assert(!Object.hasOwn(info.definition, 'resources'));
  const full = s.invoke(['info','code','--full']).data;
  assert.equal(full.definition.id, 'code');
  assert(full.definition.resources.includes('SKILL.md'));
  assert.match(info.digest, /^[a-f0-9]{64}$/);
  const validated = s.invoke(['validate']).data.tools.find(tool => tool.id === 'code');
  assert.equal(validated.skill, info.skill);
  assert.equal(validated.digest, info.digest);
  assert(!fs.existsSync(s.state));
  assert.equal(s.invoke(['info','missing']).output.error.code, 'NOT_FOUND');
});

test('list and info default to readable text and keep JSON available', t => {
  const s = setup(t);
  const list = s.raw(['list']);
  assert.equal(list.status, 0);
  assert.match(list.stdout, /Tool\s+Status\s+Name/);
  assert.match(list.stdout, /code\s+Not registered\s+Code\b/);
  assert.doesNotMatch(list.stdout, /Reason:/);
  assert.match(list.stdout, /^[\x20-\x7e\n]*$/);
  const info = s.raw(['info','code']);
  assert.equal(info.status, 0);
  for (const part of ['Tool: code', 'Status: Unavailable:', 'SHA-256:', 'Actions:', 'find-compile-db:', 'effect: read', 'Missing dependencies:']) {
    assert(info.stdout.includes(part), part);
  }
  assert.doesNotMatch(info.stdout, /Resources:|required: true|Directory:/);
  assert.match(info.stdout, /^[\x20-\x7e\n]*$/);
  const fullText = s.raw(['info','code','--full']);
  for (const part of ['Resources:', 'required: true', 'Directory:']) assert(fullText.stdout.includes(part), part);
  assert.equal(s.invoke(['list','--json']).data.tools.length, 11);
  assert.equal(s.invoke(['info','code','--json']).data.definition.actions['find-compile-db'].effect, 'read');
  assert(!Object.hasOwn(s.invoke(['info','code','--json']).data.definition.actions['find-compile-db'], 'parameters'));
  assert.equal(s.invoke(['info','code','find-compile-db','--json']).data.definition.actions['find-compile-db'].parameters.root.required, true);
  assert.equal(s.invoke(['info','code','--full','find-compile-db']).output.error.code, 'USAGE');
  assert(!fs.existsSync(s.state));
});

test('JSON output is compact by default and --pretty preserves the parsed content', t => {
  const s = setup(t);
  const compact = s.invoke(['info','code']);
  assert.equal(compact.stdout.split('\n').length, 2);
  const pretty = s.raw(['info','code','--json','--pretty']);
  assert.equal(pretty.status, 0);
  assert(pretty.stdout.includes('\n  "ok"'));
  assert.deepEqual(JSON.parse(pretty.stdout), compact.output);
  const error = s.raw(['info','missing']);
  assert.equal(error.status, 2);
  assert.equal(error.stdout.includes('\n  '), false);
  assert.equal(JSON.parse(error.stdout).error.code, 'NOT_FOUND');
  const p = s.plugin(); s.register(p);
  const plan = s.invoke(['run','sample','echo','--input',s.writeInput({text:'x'}),'--dry-run']).data;
  const run = s.raw(['run','sample','echo','--input',s.writeInput({text:'x'}),'--confirm',plan.confirmation,'--pretty']);
  assert.equal(run.status, 0);
  assert(run.stdout.includes('\n  "ok"'));
  assert.equal(JSON.parse(run.stdout).ok, true);
});

test('CLI defaults to the Pi adapter state without altering either existing state', t => {
  const s=setup(t), bundle=path.join(s.root,'bundle');fs.mkdirSync(bundle);
  for(const name of ['toolkit','src'])fs.cpSync(path.join(projectRoot,name),path.join(bundle,name),{recursive:true});
  const bin=path.join(bundle,'toolkit'), local=path.join(bundle,'.local','toolkit-state.json'), selected=path.join(s.root,'pi-state.json');
  const env={...s.env};delete env.TOOLKIT_STATE;
  function call(args,extra={}){
    const result=spawnSync(process.execPath,[bin,...args],{cwd:s.root,env:{...env,...extra},encoding:'utf8'});
    assert.equal(result.error,undefined);return {...result,body:JSON.parse(result.stdout)};
  }
  assert.equal(call(['list','--json']).body.data.state,local);
  assert.equal(call(['init','--yes']).status,0);
  assert.equal(call(['--state',selected,'init','--yes']).status,0);
  assert.equal(call(['--state',selected,'disable','plan-review']).status,0);
  const localBefore=fs.readFileSync(local),selectedBefore=fs.readFileSync(selected);
  const config=path.join(bundle,'.local','pi-adapter.json');fs.writeFileSync(config,JSON.stringify({stateFile:selected}));
  const listed=call(['list','--json']).body.data;
  assert.equal(listed.state,selected);assert.equal(listed.tools.find(x=>x.id==='plan-review').enabled,false);
  assert.equal(call(['--state',local,'list','--json']).body.data.tools.find(x=>x.id==='plan-review').enabled,true);
  assert.equal(call(['list','--json'],{TOOLKIT_STATE:local}).body.data.state,local);
  assert.deepEqual(fs.readFileSync(local),localBefore);assert.deepEqual(fs.readFileSync(selected),selectedBefore);
  fs.mkdirSync(`${selected}.lock`);
  assert.equal(call(['run','git','rebase-abort','--dry-run']).body.error.code,'BUSY');
  fs.rmSync(`${selected}.lock`,{recursive:true});
  fs.writeFileSync(config,'invalid');
  assert.equal(call(['list','--json']).body.error.code,'STATE');
  assert.equal(call(['--state',local,'list','--json']).body.data.state,local);
  assert.equal(call(['list','--json'],{TOOLKIT_STATE:local}).body.data.state,local);
});

test('built-in source updates remain available but invalidate non-read action previews', t => {
  const s=setup(t), bundle=path.join(s.root,'bundle');fs.mkdirSync(bundle);
  for(const name of ['toolkit','src'])fs.cpSync(path.join(projectRoot,name),path.join(bundle,name),{recursive:true});
  const bin=path.join(bundle,'toolkit'), output=path.join(s.root,'drafts');fs.mkdirSync(output);
  function call(args){
    const result=spawnSync(process.execPath,[bin,...args],{cwd:s.root,env:s.env,encoding:'utf8'});
    assert.equal(result.error,undefined);return {...result,body:JSON.parse(result.stdout)};
  }
  assert.equal(call(['init','--yes']).status,0);
  const input=s.writeInput({name:'fixture',kind:'workflow',description:'Offline fixture',root:output});
  const args=['run','skill-maintenance','new-skill','--input',input];
  const before=call([...args,'--dry-run']).body.data;
  fs.appendFileSync(path.join(bundle,'src/tools/skill-maintenance/SKILL.md'),'\nUpdated fixture.\n');
  assert.equal(call(['skill','skill-maintenance','--json']).status,0);
  assert.equal(call([...args,'--confirm',before.confirmation]).body.error.code,'CONFIRMATION');
  assert(!fs.existsSync(path.join(output,'fixture')));
  const after=call([...args,'--dry-run']).body.data;
  assert.notEqual(after.toolDigest,before.toolDigest);
  assert.equal(call([...args,'--confirm',after.confirmation]).status,0);
  assert(fs.existsSync(path.join(output,'fixture/SKILL.md')));
});

test('info ID ACTION scopes the contract without running or enabling the action', t => {
  const s = setup(t);
  const index = s.invoke(['info', 'redmine']).data;
  assert.deepEqual(index.actions, ['read', 'create', 'update', 'delete']);
  assert.deepEqual(Object.keys(index.definition.actions), ['read', 'create', 'update', 'delete']);
  assert.deepEqual(index.definition.actions.read.variants.includes('issue'), true);
  assert(!Object.hasOwn(index.definition, 'resources'));
  const full = s.invoke(['info', 'redmine', '--full']).data;
  const single = s.invoke(['info', 'redmine', 'read.issue']).data;
  assert.equal(single.available, false);
  assert.equal(single.digest, full.digest);
  assert(!Object.hasOwn(single, 'root'));
  assert(!Object.hasOwn(single, 'description'));
  assert.deepEqual(single.actions, ['read.issue']);
  assert(!Object.hasOwn(single.definition, 'resources'));
  const text = s.raw(['info', 'redmine', 'read.issue']);
  assert.equal(text.status, 0);
  assert.match(text.stdout, /read\.issue:[\s\S]*issueId:/);
  assert.doesNotMatch(text.stdout, /issue-create:|Resources:|Entries:/);
  assert.equal(s.invoke(['info', 'redmine', 'issue-get']).output.error.code, 'ACTION');
  for (const name of ['issue', 'constructor', 'toString']) {
    assert.equal(s.invoke(['info', 'redmine', name]).output.error.code, 'ACTION');
  }
  assert.equal(s.invoke(['info', 'mr', 'publish']).data.definition.actions.publish.effect, 'remote-write');
  assert(!fs.existsSync(s.state));
});

test('info selects several contracts in request order or rejects the entire selection', t => {
  const s = setup(t);
  const names = ['read.current-user', 'read.time-report', 'read.activity-summary', 'read.issue'];
  const full = s.invoke(['info', 'redmine', '--full']).data;
  const selected = s.invoke(['info', 'redmine', ...names, names[0]]).data;
  assert.deepEqual(selected.actions, names);
  assert.deepEqual(Object.keys(selected.definition.actions), names);
  assert.deepEqual(Object.keys(selected.dependencies), names);
  for (const name of names) {
    const variant = full.definition.actions.read.variants[name.slice('read.'.length)];
    assert.deepEqual(selected.definition.actions[name].parameters, variant.parameters);
    assert.deepEqual(selected.dependencies[name], full.dependencies.read);
  }
  const text = s.raw(['info', 'redmine', ...names]);
  for (const name of names) assert.match(text.stdout, new RegExp(`${name}:[\\s\\S]*`));
  assert.doesNotMatch(text.stdout, /issue-create:|Resources:/);
  const invalid = s.invoke(['info', 'redmine', 'read.issue', 'constructor']);
  assert.equal(invalid.output.error.code, 'ACTION');
  assert.equal(invalid.data, undefined);
  assert(!fs.existsSync(s.state));
});

test('text output preserves external data without emitting terminal control characters', t => {
  const s = setup(t);
  const p = s.plugin('sample', {title:'Example\u001b[31m', description:'First line\nSecond line'});
  assert.equal(s.invoke(['add',p.folder]).status, 0);
  for (const args of [['list'],['info','sample']]) {
    const result = s.raw(args);
    assert.equal(result.status, 0);
    assert(!result.stdout.includes('\u001b'));
    assert(result.stdout.includes('Example\\u001b[31m'));
  }
  assert(s.raw(['info','sample']).stdout.includes('First line\\nSecond line'));
  assert.equal(s.invoke(['info','sample','--json']).data.description, 'First line\nSecond line');
  assert.equal(s.invoke(['info','sample','--full','--json']).data.definition.description, 'First line\nSecond line');
});

test('an existing installation must explicitly register and enable removed GitLab guidance', t => {
  const s = setup(t);
  assert.equal(s.invoke(['init','--yes']).status, 0);
  const state = JSON.parse(fs.readFileSync(s.state));
  delete state.tools.gitlab;
  fs.writeFileSync(s.state, JSON.stringify(state));
  const before = fs.readFileSync(s.state, 'utf8');
  assert.equal(s.invoke(['info','gitlab']).data.registered, false);
  assert.equal(s.invoke(['resource','gitlab','references/comment.md','--json']).output.error.code, 'UNAVAILABLE');
  assert.equal(fs.readFileSync(s.state, 'utf8'), before);
  assert.equal(s.invoke(['add','builtin:gitlab']).status, 0);
  assert.equal(s.invoke(['enable','gitlab']).status, 0);
  assert.equal(s.invoke(['resource','gitlab','references/comment.md','--json']).status, 0);
  assert.equal(s.invoke(['run','gitlab','publish','--dry-run']).output.error.code, 'ACTION');
});

test('absolute executable and external state survive relocation without relying on PATH', t => {
  const s=setup(t); const bundle=path.join(s.root,'package with spaces'); fs.mkdirSync(bundle);
  for(const name of ['src','toolkit','package.json']) fs.cpSync(path.join(projectRoot,name),path.join(bundle,name),{recursive:true});
  const state=path.join(s.root,'persistent state.json');
  const env={...s.env,PATH:path.dirname(process.execPath)};
  let bin=path.join(bundle,'toolkit');
  const init=spawnSync(process.execPath,[bin,'--state',state,'init','--yes'],{cwd:s.root,env,encoding:'utf8'});
  assert.equal(init.status,0,init.stdout+init.stderr);
  function readSkill() {
    const result=spawnSync('/bin/bash',['-c','"$1" --state "$2" skill mr --json','fixture',bin,state],{cwd:s.root,env,encoding:'utf8'});
    assert.equal(result.status,0,result.stdout+result.stderr);
    const skill=JSON.parse(result.stdout).data;
    assert.equal(skill.toolkitPath,bin); assert.equal(skill.stateFile,state);
    assert(skill.content.includes(JSON.stringify(bin))); assert(skill.content.includes(JSON.stringify(state)));
    return skill;
  }
  readSkill();
  const moved=path.join(s.root,'moved package'); fs.renameSync(bundle,moved); bin=path.join(moved,'toolkit');
  readSkill();
  assert(!fs.existsSync(path.join(moved,'.local')));
  assert(!fs.existsSync(s.state));
});

test('doctor distinguishes missing runtime dependencies from deliberately disabled tools', t => {
  const s = setup(t);
  const first = s.invoke(['doctor']);
  assert.equal(first.status, 1);
  assert.equal(first.data.initialized, false);
  assert(!fs.existsSync(s.state));
  const plugin = s.plugin();
  plugin.definition.actions.echo.environment = ['FIXTURE_KEY'];
  plugin.save();
  s.register(plugin);
  const before = fs.readFileSync(s.state);
  const env = { ...s.env, FIXTURE_KEY: '' };
  const missing = s.invoke(['doctor', 'sample', 'echo'], { env });
  assert.equal(missing.status, 1);
  assert.deepEqual(missing.data.tools[0].missing, { echo: ['environment:FIXTURE_KEY'] });
  env.FIXTURE_KEY = 'synthetic-never-print';
  const ready = s.invoke(['doctor'], { env });
  assert.equal(ready.status, 0);
  assert.equal(ready.data.ready, true);
  assert(!ready.stdout.includes(env.FIXTURE_KEY));
  assert.deepEqual(fs.readFileSync(s.state), before);
  assert.equal(s.invoke(['doctor', 'sample', 'absent']).output.error.code, 'ACTION');
  s.invoke(['disable', 'sample']);
  assert.equal(s.invoke(['doctor', 'sample']).status, 1);
  assert.equal(s.invoke(['doctor']).status, 0);
});

test('validation plans order adapter candidates without registering or trusting them', t => {
  const s = setup(t);
  const base = s.plugin('base', { requires: ['git'] });
  const app = s.plugin('app', { requires: ['base'] });
  const plan = (...dirs) => s.invoke(['validate', '--plan', ...dirs]);
  assert.equal(plan().output.error.code, 'USAGE');
  assert.equal(plan(app.folder).output.error.code, 'REGISTRY');
  assert.equal(plan(base.folder, base.folder).output.error.code, 'CONFLICT');
  const result = plan(app.folder, base.folder).data;
  assert.deepEqual(result.tools.map(tool => tool.id), ['base', 'app']);
  assert.deepEqual(result.tools[0].blocked, ['git']);
  assert.deepEqual(result.tools[1].effects, { echo: 'read' });
  assert(!fs.existsSync(s.state));
  s.invoke(['init', '--yes']);
  const saved = fs.readFileSync(s.state);
  assert.deepEqual(plan(base.folder).data.tools[0].blocked, []);
  base.definition.requires = ['app']; base.save();
  assert.equal(plan(base.folder, app.folder).output.error.code, 'REGISTRY');
  assert.deepEqual(fs.readFileSync(s.state), saved);
});

test('external add never executes code, starts disabled, and requires source trust', t => {
  const s = setup(t);
  const p = s.plugin();
  const marker = path.join(s.root, 'executed');
  fs.writeFileSync(path.join(p.folder,'script.mjs'), `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker)},'yes'); console.log('{}');`);
  assert.equal(s.invoke(['add',p.folder]).status, 0);
  assert(!fs.existsSync(marker));
  const disabledList = s.raw(['list']).stdout;
  assert.match(disabledList, /sample\s+Disabled\s+sample/);
  assert.doesNotMatch(disabledList, /Reason:/);
  assert.equal(s.invoke(['skill','sample','--json']).output.error.code, 'UNAVAILABLE');
  assert.equal(s.invoke(['enable','sample']).output.error.code, 'TRUST');
  const info = s.invoke(['info','sample']).data;
  assert.equal(s.invoke(['enable','sample','--trust',info.digest]).status, 0);
  assert(!fs.existsSync(marker));
  fs.appendFileSync(path.join(p.folder,'script.mjs'),'\n// changed');
  const stale = s.invoke(['list']).data.tools.find(tool => tool.id === 'sample');
  assert.equal(stale.enabled, true);
  assert.equal(stale.available, false);
  assert.match(stale.reason, /Source changed/);
  const changedList = s.raw(['list']).stdout;
  assert.match(changedList, /sample\s+Source changed/);
  assert.doesNotMatch(changedList, /Reason:/);
  assert.match(s.raw(['info','sample']).stdout, /Status: Unavailable: Source changed/);
  assert.notEqual(s.invoke(['info','sample']).data.digest, info.digest);
  assert.equal(s.invoke(['skill','sample','--json']).output.error.code, 'UNAVAILABLE');
  assert.equal(s.invoke(['run','sample','echo','--input',s.writeInput({text:'x'})]).output.error.code, 'UNAVAILABLE');
  assert(!fs.existsSync(marker));
});

test('interactive review binds trust to the displayed source and registration', { timeout: 60000 }, async t => {
  const s = setup(t); const p = s.plugin();
  assert.equal(s.invoke(['add',p.folder]).status, 0);
  const original = fs.readFileSync(s.state, 'utf8');
  const digest = s.invoke(['info','sample']).data.digest;
  const piped = s.invoke(['enable','sample','--review'], { input: 'yes\n' });
  assert.equal(piped.output.error.code, 'CONFIRMATION');
  assert.equal(s.invoke(['enable','sample','--review','--trust',digest]).output.error.code, 'USAGE');
  assert.equal(fs.readFileSync(s.state, 'utf8'), original);

  const terminal = `
import os, pty, select, subprocess, sys
master, slave = pty.openpty()
child = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave)
os.close(slave)
inputs = [master, 0]
while True:
    ready, _, _ = select.select(inputs, [], [], 20)
    if not ready:
        child.terminate()
        break
    if 0 in ready:
        data = os.read(0, 65536)
        if data: os.write(master, data)
        else: inputs.remove(0)
    if master in ready:
        try: data = os.read(master, 65536)
        except OSError: break
        if not data: break
        os.write(1, data)
os.close(master)
sys.exit(child.wait(timeout=5))
`;
  async function review(answer, beforeAnswer = () => {}) {
    const child = spawn('python3', ['-u','-c',terminal,process.execPath,executable,'enable','sample','--review'],
      { cwd: s.root, env: s.env, stdio: ['pipe','pipe','pipe'] });
    let output = '', stderr = '', answered = false;
    child.stdout.on('data', chunk => {
      output += chunk;
      if (!answered && output.includes('Type yes to trust')) {
        answered = true;
        try { beforeAnswer(); child.stdin.end(answer === null ? '\x04' : `${answer}\n`); }
        catch (error) { stderr += String(error); child.stdin.end('no\n'); }
      }
    });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const [code] = await once(child, 'close');
    assert.equal(stderr, '');
    assert(answered, output);
    return { code, output };
  }

  const rejected = await review('no');
  assert.equal(rejected.code, 2);
  assert(rejected.output.includes('"code":"CONFIRMATION"'));
  assert(rejected.output.includes(s.state));
  assert(rejected.output.includes(p.folder));
  assert(rejected.output.includes(`Directory: ${p.folder}`));
  assert(rejected.output.includes(digest));
  assert(rejected.output.includes('parameters:'));
  assert(rejected.output.includes('text:'));
  assert.equal(fs.readFileSync(s.state, 'utf8'), original);
  const eof = await review(null);
  assert.equal(eof.code, 2);
  assert(eof.output.includes('"code":"CONFIRMATION"'));
  assert.equal(fs.readFileSync(s.state, 'utf8'), original);

  const changed = await review('yes', () => fs.appendFileSync(path.join(p.folder,'script.mjs'), '\n// changed during review'));
  assert.equal(changed.code, 2);
  assert(changed.output.includes('"code":"TRUST"'));
  assert.equal(fs.readFileSync(s.state, 'utf8'), original);

  const accepted = await review('yes');
  assert.equal(accepted.code, 0, accepted.output);
  const current = s.invoke(['info','sample']).data;
  assert.equal(current.available, true);
  assert.notEqual(current.digest, digest);
  assert.equal(JSON.parse(fs.readFileSync(s.state)).tools.sample.digest, current.digest);

  const concurrent = await review('yes', () => assert.equal(s.invoke(['disable','sample']).status, 0));
  assert.equal(concurrent.code, 2);
  assert(concurrent.output.includes('"code":"TRUST"'));
  assert.equal(s.invoke(['info','sample']).data.enabled, false);
});

test('list keeps non-redundant dependency failure details', t => {
  const s = setup(t);
  const dependency = s.plugin('dependency');
  const dependent = s.plugin('dependent', {requires: ['dependency']});
  s.register(dependency);
  s.register(dependent);
  fs.appendFileSync(path.join(dependency.folder,'script.mjs'),'\n// changed');
  const result = s.raw(['list']);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /dependency\s+Source changed/);
  assert.match(result.stdout, /dependent\s+Unavailable/);
  assert.match(result.stdout, /Reason: dependency: Source changed;/);
  assert.doesNotMatch(result.stdout, /Reason: Source changed;/);
  const listed = s.invoke(['list','--json']).data.tools.find(tool => tool.id === 'dependent');
  assert.match(listed.reason, /^dependency: Source changed;/);
});

test('argv preserves spaces, quotes and shell metacharacters; invalid inputs are rejected', t => {
  const s = setup(t); const p = s.plugin(); s.register(p);
  const text = `hello 中文 'quoted'; touch ${path.join(s.root,'injection')}`;
  const input = s.writeInput({text});
  const result = s.invoke(['run','sample','echo','--input',input]);
  assert.equal(result.status, 0, result.stdout);
  assert.deepEqual(result.output.data.args, [text]);
  assert(!fs.existsSync(path.join(s.root,'injection')));
  for (const value of [{}, {text:3}, {text:'--help'}, {text:'x',unknown:1}]) {
    assert.equal(s.invoke(['run','sample','echo','--input',s.writeInput(value)]).status, 2);
  }
  assert.equal(s.invoke(['run','sample','missing']).output.error.code, 'ACTION');
  assert.equal(s.invoke(['run','sample','echo','--surprise']).status, 2);
  assert.equal(s.invoke(['list','--__proto__','ignored']).output.error.code, 'USAGE');
  const invalidUtf8=Buffer.concat([Buffer.from('{"text":"'),Buffer.from([255]),Buffer.from('"}')]);
  const invalidFile=path.join(s.root,'invalid.json');fs.writeFileSync(invalidFile,invalidUtf8);
  assert.equal(s.invoke(['run','sample','echo','--input',invalidFile]).output.error.code,'INVALID');
  assert.equal(s.invoke(['run','sample','echo','--input','-'],{input:invalidUtf8}).output.error.code,'INPUT');
  const piped = s.invoke(['run','sample','echo','--input','-'], { input: JSON.stringify({text:'stdin'}) });
  assert.deepEqual(piped.output.data.args, ['stdin']);
});

test('run explains --input - when called with a stdin path or Bash process substitution', t => {
  const s = setup(t);
  assert.equal(s.invoke(['init','--yes']).status, 0);
  const args = ['run','redmine','read','--dry-run','--input'];
  const input = JSON.stringify({resource: 'issue', issueId: 1});
  const bash = spawnSync('bash', ['-c', '"$@" <(printf \'%s\' "$INPUT_JSON")', 'bash', process.execPath, executable, ...args], {
    cwd: s.root, env: {...s.env, INPUT_JSON: input}, encoding: 'utf8', timeout: 5000,
  });
  assert.equal(bash.error, undefined);
  for (const result of [bash, s.invoke([...args,'/dev/stdin'], {input})]) {
    assert.equal(result.status, 2, result.stdout);
    const error = JSON.parse(result.stdout).error;
    assert.equal(error.code, 'INVALID');
    assert.match(error.message, /use --input - and pipe or redirect JSON to stdin/);
  }
  const preview = s.invoke([...args,'-'], {input});
  assert.equal(preview.status, 0, preview.stdout);
  assert.equal(preview.data.args[preview.data.args.indexOf('--issue-id') + 1], '1');
});

test('write confirmation binds inputs, files, source, cwd and environment; dry-run does not execute', t => {
  const s = setup(t); const p = s.plugin();
  p.definition.actions.echo.effect = 'local-write';
  p.definition.actions.echo.parameters.request = { type:'string',required:true,flag:'--request',file:true }; p.save();
  s.register(p);
  const request = path.join(s.root,'request.json'); fs.writeFileSync(request,'{"value":1}');
  const input = s.writeInput({text:'approved',request});
  const args = ['run','sample','echo','--input',input];
  const preview = s.invoke([...args,'--dry-run']).data;
  assert.equal(s.invoke(args).output.error.code, 'CONFIRMATION');
  assert.equal(s.invoke([...args,'--confirm',preview.confirmation]).status, 0);
  fs.writeFileSync(request,'{"value":2}');
  assert.equal(s.invoke([...args,'--confirm',preview.confirmation]).output.error.code, 'CONFIRMATION');
  fs.writeFileSync(request,'{"value":1}');
  const alternate = path.join(s.root,'alternate'); fs.mkdirSync(alternate);
  assert.equal(s.invoke([...args,'--cwd',alternate,'--confirm',preview.confirmation]).output.error.code,'CONFIRMATION');
  assert.equal(s.invoke([...args,'--confirm',preview.confirmation],{ env:{...s.env, EXTRA_TARGET:'changed'} }).output.error.code,'CONFIRMATION');
});

test('changed Pi reasoning level invalidates confirmation before the action starts', t => {
  const s = setup(t);
  s.env.PI_REASONING_LEVEL = 'low';
  s.env.TEST_MARKER = path.join(s.root, 'ran');
  s.env.TEST_SECRET = 'synthetic-secret-not-for-output';
  const p = s.plugin();
  p.definition.actions.echo.effect = 'local-write';
  fs.writeFileSync(path.join(p.folder, 'script.mjs'), "import fs from 'node:fs'; fs.writeFileSync(process.env.TEST_MARKER, 'ran'); console.log('{}');\n");
  p.save(); s.register(p);
  const input = s.writeInput({text: 'approved'});
  const args = ['run', 'sample', 'echo', '--input', input];
  const preview = s.invoke([...args, '--dry-run']).data;
  const changed = s.invoke([...args, '--confirm', preview.confirmation], {env: {...s.env, PI_REASONING_LEVEL: 'high'}});
  assert.equal(changed.output.error.code, 'CONFIRMATION');
  assert.match(changed.output.error.message, /process environment/);
  assert(!changed.stdout.includes(s.env.TEST_SECRET));
  assert(!fs.existsSync(s.env.TEST_MARKER));
  assert.equal(s.invoke([...args, '--confirm', preview.confirmation]).status, 0);
  assert(fs.existsSync(s.env.TEST_MARKER));
});

test('relocated MR publisher imports checked read-only code without mutating its source tree', t => {
  const s=setup(t); const bundle=path.join(s.root,'bundle'); fs.mkdirSync(bundle);
  for(const name of ['src','toolkit','package.json']) fs.cpSync(path.join(projectRoot,name),path.join(bundle,name),{recursive:true});
  const query=path.join(bundle,'src','tools','gitlab');
  const before=loadTool(query).digest;
  const env={...s.env,TOOLKIT_STATE:path.join(s.root,'relocated-state.json')}; delete env.PYTHONDONTWRITEBYTECODE;
  const call=(args)=>spawnSync(process.execPath,[path.join(bundle,'toolkit'),...args],{cwd:s.root,env,encoding:'utf8'});
  assert.equal(call(['init','--yes']).status,0);
  const request=path.join(s.root,'invalid-comment.json'); fs.writeFileSync(request,'{}');
  const result=call(['run','mr','preview','--input',s.writeInput({request})]);
  assert.equal(result.status,1,result.stdout+result.stderr);
  assert.equal(JSON.parse(result.stdout).data.error.code,'invalid_input');
  assert.equal(loadTool(query).digest,before);
  assert(!fs.existsSync(path.join(query,'scripts','__pycache__')));
  const approvalDir=path.join(s.root,'approvals');
  const input=s.writeInput({request,approvalDir,confirmedDigest:'fixture',source:'fixture approval'});
  const args=['run','mr','record-approval','--input',input];
  const preview=JSON.parse(call([...args,'--dry-run']).stdout).data;
  assert.equal(preview.dependencies['gitlab'].digest,before);
  fs.appendFileSync(path.join(query,'scripts','mr.py'),'\n# changed read source\n');
  assert.equal(JSON.parse(call([...args,'--confirm',preview.confirmation]).stdout).error.code,'CONFIRMATION');
  const digest=JSON.parse(call(['info','gitlab','--json']).stdout).data.digest;
  assert.equal(call(['enable','gitlab','--trust',digest]).status,0);
  assert.equal(JSON.parse(call([...args,'--confirm',preview.confirmation]).stdout).error.code,'CONFIRMATION');
  assert(!fs.existsSync(approvalDir));
});

test('action confirmation binds direct and transitive required sources after re-trust', t => {
  const s=setup(t);
  const leaf=s.plugin('leaf'); s.register(leaf);
  const middle=s.plugin('middle',{requires:['leaf']}); s.register(middle);
  const caller=s.plugin('caller',{requires:['middle']});
  caller.definition.actions.echo.effect='local-write'; caller.save(); s.register(caller);
  const args=['run','caller','echo','--input',s.writeInput({text:'approved'})];
  const preview=s.invoke([...args,'--dry-run']).data;
  assert.deepEqual(Object.keys(preview.dependencies).sort(),['leaf','middle']);
  assert.equal(preview.dependencies.leaf.digest,loadTool(leaf.folder).digest);
  assert.equal(preview.dependencies.middle.root,middle.folder);
  assert.equal(s.invoke([...args,'--confirm',preview.confirmation]).status,0);
  fs.appendFileSync(path.join(leaf.folder,'script.mjs'),'\n// updated dependency');
  assert.equal(s.invoke([...args,'--confirm',preview.confirmation]).output.error.code,'UNAVAILABLE');
  assert.equal(s.invoke(['enable','leaf','--trust',s.invoke(['info','leaf']).data.digest]).status,0);
  assert.equal(s.invoke([...args,'--confirm',preview.confirmation]).output.error.code,'CONFIRMATION');
  const updated=s.invoke([...args,'--dry-run']).data;
  assert.notEqual(updated.confirmation,preview.confirmation);
  assert.equal(s.invoke([...args,'--confirm',updated.confirmation]).status,0);
});

test('registry conflicts block only affected tools and dependencies, not unrelated operations', t => {
  const s=setup(t); s.invoke(['init','--yes']);
  const dependent=s.plugin('dependent',{requires:['plan-review']}); s.register(dependent);
  const chained=s.plugin('chained',{requires:['dependent']}); s.register(chained);
  const conflict=s.plugin('plan-review');
  const state=JSON.parse(fs.readFileSync(s.state));
  state.tools['plan-review']={source:conflict.folder,enabled:true,digest:loadTool(conflict.folder).digest};
  fs.writeFileSync(s.state,JSON.stringify(state));
  const original=fs.readFileSync(s.state);
  const listed=s.invoke(['list']);
  assert.equal(listed.status,1);
  assert(listed.data.diagnostics.some(item=>item.id==='plan-review' && item.code==='CONFLICT'));
  assert.equal(s.invoke(['validate']).output.error.code,'REGISTRY');
  for(const args of [['info','plan-review'],['skill','plan-review','--json'],['resources','plan-review'],
    ['resource','plan-review','SKILL.md','--json'],['run','plan-review','missing','--dry-run'],['enable','plan-review']]) {
    assert.equal(s.invoke(args).output.error.code,'CONFLICT',args.join(' '));
  }
  for(const id of ['dependent','chained']) assert.equal(s.invoke(['skill',id,'--json']).output.error.code,'UNAVAILABLE');
  assert.equal(s.invoke(['enable','dependent','--trust',loadTool(dependent.folder).digest]).output.error.code,'DEPENDENCY');
  assert.equal(s.invoke(['skill','git','--json']).status,0);
  assert.equal(s.invoke(['resource','git','SKILL.md','--json']).status,0);
  assert.equal(s.invoke(['run','git','status','--dry-run']).status,0);
  assert.deepEqual(fs.readFileSync(s.state),original);

  const independent=s.plugin('independent');
  const added=s.invoke(['add',independent.folder]);
  assert.equal(added.status,0);
  assert(added.data.diagnostics.some(item=>item.id==='plan-review' && item.code==='CONFLICT'));
  assert.equal(s.invoke(['enable','independent']).output.error.code,'TRUST');
  assert.equal(s.invoke(['enable','independent','--trust',s.invoke(['info','independent']).data.digest]).status,0);
  assert.equal(s.invoke(['skill','independent','--json']).status,0);
  const invalid=s.plugin('invalid-dependent',{requires:['missing-dependency']});
  const beforeInvalid=fs.readFileSync(s.state);
  assert.equal(s.invoke(['add',invalid.folder]).output.error.code,'REGISTRY');
  assert.deepEqual(fs.readFileSync(s.state),beforeInvalid);
  assert.equal(s.invoke(['remove','plan-review','--yes']).output.error.code,'DEPENDENCY');
  assert.equal(s.invoke(['disable','dependent']).output.error.code,'DEPENDENCY');
  assert.equal(s.invoke(['disable','chained']).status,0);
  assert.equal(s.invoke(['disable','dependent']).status,0);
  assert.equal(s.invoke(['remove','plan-review','--yes']).status,0);
  assert(fs.existsSync(conflict.folder));
  assert.equal(s.invoke(['skill','plan-review','--json']).output.error.code,'UNAVAILABLE');
  assert.equal(s.invoke(['add','builtin:plan-review']).status,0);
  assert.equal(s.invoke(['enable','plan-review']).status,0);
});

test('disable/remove reject active dependents; removal preserves source and upgrades do not restore', t => {
  const s = setup(t); s.invoke(['init','--yes']);
  assert.deepEqual(s.invoke(['disable','gitlab']).output.error.details,['mr']);
  assert.equal(s.invoke(['disable','mr']).status,0);
  assert.equal(s.invoke(['disable','gitlab']).status,0);
  assert.equal(s.invoke(['resource','gitlab','SKILL.md']).output.error.code,'UNAVAILABLE');
  assert.equal(s.invoke(['enable','mr']).output.error.code,'DEPENDENCY');
  assert.equal(s.invoke(['remove','plan-review','--yes']).status,0);
  assert.equal(s.invoke(['list']).data.tools.find(tool=>tool.id==='plan-review').registered,false);
  assert.equal(s.invoke(['add','builtin:plan-review']).status,0);
  assert.equal(s.invoke(['skill','plan-review','--json']).output.error.code,'UNAVAILABLE');
  assert.equal(s.invoke(['enable','plan-review']).status,0);
  const p=s.plugin(); s.register(p);
  assert.equal(s.invoke(['remove','sample','--yes']).status,0);
  assert(fs.existsSync(path.join(p.folder,'script.mjs')));
});

test('broken external sources can be removed without affecting other tools', t => {
  const s=setup(t); const p=s.plugin(); s.register(p);
  fs.writeFileSync(path.join(p.folder,'tool.json'),'{broken');
  const broken = s.raw(['list']);
  assert.equal(broken.status,1);
  assert.match(broken.stdout,/Registry issues:/);
  assert.match(broken.stdout,/sample: INVALID/);
  assert.equal(s.invoke(['list']).status,1);
  assert.equal(s.invoke(['remove','sample','--yes']).status,0);
  assert.equal(s.invoke(['list']).status,0);
});

test('reject alias fields, duplicate IDs, dependency cycles, unsafe paths and symlinks before registration', t => {
  const s=setup(t);
  for (const aliases of [[], ['gitlab-query']]) {
    const alias=s.plugin(`alias-${aliases.length}`,{aliases});
    assert.equal(s.invoke(['add',alias.folder]).output.error.code,'INVALID');
  }
  const duplicate=s.plugin('gitlab');
  assert.equal(s.invoke(['add',duplicate.folder]).output.error.code,'CONFLICT');
  const loop=s.plugin('loop',{requires:['loop']});
  assert.equal(s.invoke(['add',loop.folder]).status,2);
  const escape=s.plugin('escape'); escape.definition.resources.push('../outside'); escape.save();
  assert.equal(s.invoke(['validate',escape.folder]).output.error.code,'PATH');
  const link=s.plugin('link'); fs.symlinkSync(path.join(s.root,'unrelated'),path.join(link.folder,'leak'));
  assert.equal(s.invoke(['add',link.folder]).output.error.code,'PATH');
  s.invoke(['init','--yes']);
  for (const name of ['../tool.json','references/../SKILL.md','/etc/passwd','..\\tool.json']) assert.equal(s.invoke(['resource','plan-review',name]).output.error.code,'PATH');
  assert.equal(s.invoke(['resource','plan-review','tool.json']).output.error.code,'RESOURCE');
});

test('corrupt/symlink state fails closed and remains unchanged; lock contention is explicit', t => {
  const s=setup(t); fs.writeFileSync(s.state,'broken');
  assert.equal(s.invoke(['list']).output.error.code,'STATE');
  assert.equal(fs.readFileSync(s.state,'utf8'),'broken');
  fs.unlinkSync(s.state);
  const other=path.join(s.root,'other'); fs.writeFileSync(other,'{}'); fs.symlinkSync(other,s.state);
  assert.equal(s.invoke(['init','--yes']).output.error.code,'STATE');
  assert.equal(fs.readFileSync(other,'utf8'),'{}');
  fs.unlinkSync(s.state);
  fs.mkdirSync(`${s.state}.lock`);
  assert.equal(s.invoke(['init','--yes']).output.error.code,'BUSY');
  assert(!fs.existsSync(s.state));
});

test('accepted nonzero exit remains visible; malformed JSON and stderr failures are not successes', t => {
  const s=setup(t); const p=s.plugin(); p.definition.actions.echo.exitCodes={'0':'same','1':'different'}; p.save();
  fs.writeFileSync(path.join(p.folder,'script.mjs'),'console.log("{}"); process.exitCode=1;'); s.register(p);
  const result=s.invoke(['run','sample','echo','--input',s.writeInput({text:'x'})]);
  assert.equal(result.status,1); assert.equal(result.output.ok,true); assert.equal(result.output.status,'different');
  fs.writeFileSync(path.join(p.folder,'script.mjs'),'console.log("not json");');
  s.invoke(['enable','sample','--trust',s.invoke(['info','sample']).data.digest]);
  const invalid=s.invoke(['run','sample','echo','--input',s.writeInput({text:'x'})]);
  assert.equal(invalid.output.status,'INVALID_OUTPUT'); assert.equal(invalid.output.ok,false);
  fs.writeFileSync(path.join(p.folder,'script.mjs'),'console.log(JSON.stringify({ok:false,error:{partial:[{id:3}]}})); console.error("fixture failure"); process.exitCode=9;');
  s.invoke(['enable','sample','--trust',s.invoke(['info','sample']).data.digest]);
  const partial=s.invoke(['run','sample','echo','--input',s.writeInput({text:'x'})]);
  assert.equal(partial.status,9);assert.equal(partial.output.ok,false);assert.equal(partial.output.complete,false);
  assert.equal(partial.output.data.error.partial[0].id,3);assert(partial.output.stderr.includes('fixture failure'));
  fs.writeFileSync(path.join(p.folder,'script.mjs'),'process.stdout.write(Buffer.from([34,255,34]));');
  s.invoke(['enable','sample','--trust',s.invoke(['info','sample']).data.digest]);
  assert.equal(s.invoke(['run','sample','echo','--input',s.writeInput({text:'x'})]).output.status,'INVALID_OUTPUT');
});

test('timeout and output overflow terminate the action and release its lock', t => {
  const s=setup(t); const p=s.plugin();
  fs.writeFileSync(path.join(p.folder,'script.mjs'),'setInterval(()=>{},1000);'); s.register(p);
  const args=['run','sample','echo','--input',s.writeInput({text:'x'})];
  const timeout=s.invoke([...args,'--timeout','100']);
  assert.equal(timeout.output.status,'TIMEOUT'); assert(!fs.existsSync(`${s.state}.lock`));
  fs.writeFileSync(path.join(p.folder,'script.mjs'),'process.stdout.write("x".repeat(5*1024*1024));');
  s.invoke(['enable','sample','--trust',s.invoke(['info','sample']).data.digest]);
  const overflow=s.invoke(args);
  assert.equal(overflow.output.status,'OUTPUT_LIMIT'); assert.equal(overflow.output.truncated,true);
  assert(!fs.existsSync(`${s.state}.lock`));
});

test('an active action blocks configuration changes; SIGTERM cancels and unlocks', async t => {
  const s=setup(t); const p=s.plugin();
  fs.writeFileSync(path.join(p.folder,'script.mjs'),'setInterval(()=>{},1000);'); s.register(p);
  const child=spawn(process.execPath,[executable,'run','sample','echo','--input',s.writeInput({text:'x'})],{cwd:s.root,env:s.env,stdio:['ignore','pipe','pipe']});
  t.after(()=>{if(child.exitCode===null) child.kill('SIGKILL');});
  let output=''; child.stdout.on('data',part=>output+=part);
  // Poll a local test synchronization marker, not an agent/background task.
  for(let i=0;i<100 && !fs.existsSync(`${s.state}.lock/owner.json`);i++) await new Promise(resolve=>setTimeout(resolve,10));
  assert(fs.existsSync(`${s.state}.lock/owner.json`));
  assert.equal(s.invoke(['disable','sample']).output.error.code,'BUSY');
  child.kill('SIGTERM'); await once(child,'close');
  assert.equal(JSON.parse(output).status,'CANCELLED');
  assert(!fs.existsSync(`${s.state}.lock`));
});

test('a colliding read waits for the active action without replaying it', async t => {
  const s=setup(t); const p=s.plugin();
  p.definition.actions.write={...p.definition.actions.echo,effect:'local-write'}; p.save();
  fs.writeFileSync(path.join(p.folder,'script.mjs'), `
    import fs from 'node:fs';
    const id = process.argv[2];
    fs.appendFileSync('calls', id + '\\n');
    if (id === 'first') while (!fs.existsSync('release')) await new Promise(resolve => setTimeout(resolve, 20));
    console.log(JSON.stringify({id}));
  `);
  s.register(p);
  function start(id) {
    const cmd=['run','sample','echo','--input','-'];
    const child=spawn(process.execPath,[executable,...cmd],{cwd:s.root,env:s.env,stdio:['pipe','pipe','ignore']});
    const done=once(child,'close');
    t.after(()=>{if(child.exitCode===null) child.kill('SIGTERM');});
    let output=''; child.stdout.on('data',part=>output+=part);
    child.stdin.end(JSON.stringify({text:id}));
    return async () => {const [code]=await done; assert.equal(code,0,output); assert.equal(JSON.parse(output).data.id,id);};
  }
  const marker=path.join(s.root,'calls');
  const first=start('first');
  for(let i=0;i<150 && !fs.existsSync(marker);i++) await new Promise(resolve=>setTimeout(resolve,10));
  assert(fs.existsSync(marker));
  const second=start('second');
  assert.equal(s.invoke(['disable','sample']).output.error.code,'BUSY');
  assert.equal(s.invoke(['run','sample','write','--input',s.writeInput({text:'write'}),'--dry-run']).output.error.code,'BUSY');
  assert.equal(fs.readFileSync(marker,'utf8'),'first\n');
  fs.writeFileSync(path.join(s.root,'release'),'');
  await Promise.all([first(),second()]);
  assert.equal(fs.readFileSync(marker,'utf8'),'first\nsecond\n');
  assert(!fs.existsSync(`${s.state}.lock`));
});

test('packaged action contracts preserve Git comparison semantics and private data consent', t => {
  const s=setup(t); s.invoke(['init','--yes']);
  const info=s.invoke(['info','mr','--full']).data;
  assert.deepEqual(info.definition.actions['compare-refs'].exitCodes,{'0':'same','1':'different'});
  const mr=info.definition.actions;
  assert.equal(s.invoke(['info','gitlab','mr-snapshot']).data.definition.actions['mr-snapshot'].timeoutMs,150000);
  assert.equal(s.invoke(['info','gitlab','mr-collect']).data.definition.actions['mr-collect'].timeoutMs,660000);
  assert.equal(mr.publish.timeoutMs,660000);
  const collect=['run','gitlab','mr-collect','--input',s.writeInput({url:'https://gitlab.example.test/group/project/-/merge_requests/7'}),'--dry-run'];
  assert.equal(s.invoke(collect).data.timeoutMs,660000);
  assert.equal(s.invoke([...collect,'--timeout','300000']).data.timeoutMs,300000);
  const activity=s.invoke(['info','personal-work','pi-activity']).data.definition.actions['pi-activity'];
  assert.equal(activity.parameters.root.required,false); assert.equal(activity.effect,'private-read');
  assert.equal(s.invoke(['run','personal-work','pi-activity','--input',s.writeInput({start:'2026-01-01',end:'2026-01-01',root:s.root})]).output.error.code,'INPUT');
  const tool=loadTool(path.join(projectRoot,'src','tools','redmine'));
  const plan=prepare(tool,'create',{resource:'time-entry',issueId:1,hours:2,activityId:3,spentOn:'2026-01-01',comments:'test'},s.root);
  assert.equal(plan.effect,'remote-write'); assert(plan.requiresConfirmation);
  assert(plan.args.includes('--no-cache'));
  for(const url of ['https://user:fixture-secret@gitlab.example.com/g/p/-/merge_requests/1','https://gitlab.example.com/g/p/-/merge_requests/1?private_token=fixture-secret']) {
    const denied=s.invoke(['run','gitlab','mr-collect','--input',s.writeInput({url}),'--dry-run']);
    assert.equal(denied.output.error.code,'INPUT');assert(!denied.stdout.includes('fixture-secret'));
  }
});

test('Redmine wrapper only contacts local mock, rejects redirects, and never overwrites downloads', async t => {
  const s=setup(t); s.invoke(['init','--yes']);
  let redirect=false; let failure=false; let writes=0; let redirectedRequests=0; let submitted;
  const canary=http.createServer((request,response)=>{redirectedRequests++;response.setHeader('Content-Type','application/json');response.end('{"user":{"id":8}}');});
  canary.listen(0,'127.0.0.1');await once(canary,'listening');
  t.after(()=>new Promise(resolve=>{canary.close(resolve);canary.closeAllConnections();}));
  const server=http.createServer((request,response)=>{
    if(request.method==='POST') {
      writes++;let body='';request.on('data',part=>body+=part);request.on('end',()=>{
        submitted=JSON.parse(body);response.setHeader('Content-Type','application/json');response.end(JSON.stringify({time_entry:{...submitted.time_entry,id:99}}));
      });return;
    }
    if(redirect) {response.writeHead(302,{Location:`http://127.0.0.1:${canary.address().port}/no`});response.end();return;}
    if(failure) {response.writeHead(403);response.end('server-private-secret');return;}
    if(request.url.startsWith('/attachments/')) {response.end('fixture');return;}
    if(request.url.startsWith('/projects.json')) {response.setHeader('Content-Type','application/json');response.end('{"projects":[],"total_count":0}');return;}
    response.setHeader('Content-Type','application/json'); response.end(JSON.stringify({user:{id:7,login:'fixture',firstname:'Test',lastname:'User'}}));
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const env={...s.env,REDMINE_BASE_URL:`http://127.0.0.1:${server.address().port}`,REDMINE_API_KEY:'offline-fixture'};
  async function invoke(args) {
    const child=spawn(process.execPath,[executable,...args],{cwd:s.root,env,stdio:['ignore','pipe','pipe']});
    let text='';child.stdout.on('data',chunk=>text+=chunk); const [code]=await once(child,'close');
    return {code,body:JSON.parse(text)};
  }
  const query=await invoke(['run','redmine','read','--input',s.writeInput({resource:'current-user'})]);
  assert.equal(query.code,0);assert(query.body.stdout.includes('7'));assert.equal(writes,0);
  const cache=path.join(s.root,'.cache/skills/redmine/versions.json'); fs.mkdirSync(path.dirname(cache),{recursive:true});
  const stale=JSON.stringify({cached_at:new Date().toISOString(),total_versions:1,versions:{999:{id:999,name:'other-instance'}}}); fs.writeFileSync(cache,stale);
  const versions=await invoke(['run','redmine','read','--input',s.writeInput({resource:'versions'})]);
  assert.equal(versions.body.data.total_versions,0); assert.equal(versions.body.data.cache_path,null);
  assert.equal(fs.readFileSync(cache,'utf8'),stale);
  redirect=true;
  const redirected=await invoke(['run','redmine','read','--input',s.writeInput({resource:'current-user'})]);
  assert.equal(redirected.body.ok,false);assert(!JSON.stringify(redirected).includes('offline-fixture'));assert.equal(redirectedRequests,0);
  redirect=false;failure=true;
  const rejected=await invoke(['run','redmine','read','--input',s.writeInput({resource:'current-user'})]);assert.equal(rejected.body.ok,false);assert(!JSON.stringify(rejected).includes('server-private-secret'));
  failure=false;
  const output=path.join(s.root,'attachment'); fs.writeFileSync(output,'preserve');
  const args=['run','redmine','create','--input',s.writeInput({resource:'attachment-file',attachmentId:1,output})];
  const preview=await invoke([...args,'--dry-run']);
  const denied=await invoke(args);assert.equal(denied.body.error.code,'CONFIRMATION');
  const download=await invoke([...args,'--confirm',preview.body.data.confirmation]);
  assert.equal(download.body.ok,false);assert.equal(fs.readFileSync(output,'utf8'),'preserve');
  const invalidArgs=['run','redmine','create','--input',s.writeInput({resource:'time-entry',issueId:1,hours:2,activityId:3,spentOn:'2026-02-30',comments:'fixture'})];
  const invalidPreview=await invoke([...invalidArgs,'--dry-run']);
  const invalid=await invoke([...invalidArgs,'--confirm',invalidPreview.body.data.confirmation]);
  assert.equal(invalid.body.ok,false); assert.equal(writes,0);
  s.writeInput({resource:'time-entry',issueId:1,hours:2,activityId:3,spentOn:'2026-01-01',comments:'fixture'});
  const validPreview=await invoke([...invalidArgs,'--dry-run']);
  const created=await invoke([...invalidArgs,'--confirm',validPreview.body.data.confirmation]);
  assert.equal(created.body.ok,true);assert.equal(created.body.data.time_entry.id,99);assert.equal(writes,1);
  assert.deepEqual(submitted,{time_entry:{issue_id:'1',hours:2,activity_id:'3',spent_on:'2026-01-01',comments:'fixture'}});
});

test('Redmine issue-create requires exact confirmation and returns a created issue ID', async t => {
  const s=setup(t); s.invoke(['init','--yes']);
  const requests=[];
  let status=201;
  let result={issue:{id:99}};
  const server=http.createServer(async (request,response)=>{
    let body=''; for await(const chunk of request) body+=chunk;
    requests.push({method:request.method,url:request.url,key:request.headers['x-redmine-api-key'],body:JSON.parse(body)});
    response.writeHead(status,{'Content-Type':'application/json'});
    response.end(JSON.stringify(result));
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const baseUrl=`http://127.0.0.1:${server.address().port}/redmine/`;
  const env={...s.env,REDMINE_BASE_URL:baseUrl,REDMINE_API_KEY:'offline-fixture'};
  const input={resource:'issue',projectId:1,subject:'新建任务',description:'h2. 内容\n\n* 第一项\n* 第二项',trackerId:2,assignedToId:3,statusId:4,priorityId:5,fixedVersionId:6,parentIssueId:7};
  const args=['run','redmine','create','--input',s.writeInput(input)];
  async function invoke(extra=[]) {
    const child=spawn(process.execPath,[executable,...args,...extra],{cwd:s.root,env,stdio:['ignore','pipe','pipe']});
    let text=''; child.stdout.on('data',chunk=>text+=chunk); const [code]=await once(child,'close');
    return {code,body:JSON.parse(text)};
  }
  async function preview() { const {code,body}=await invoke(['--dry-run']); assert.equal(code,0); return body.data; }
  async function confirm(plan) { return invoke(['--confirm',plan.confirmation]); }
  const plan=await preview();
  assert.equal(plan.effect,'remote-write'); assert(plan.requiresConfirmation);
  assert.equal(plan.targets.REDMINE_BASE_URL,baseUrl);
  assert(!JSON.stringify(plan).includes('offline-fixture'));
  assert.equal((await invoke()).body.error.code,'CONFIRMATION');
  s.writeInput({...input,subject:'changed'});
  assert.equal((await confirm(plan)).body.error.code,'CONFIRMATION');
  for(const invalid of [{subject:'missing project'},{projectId:0,subject:'invalid'},{projectId:1},{...input,trackerId:'2'}]) {
    s.writeInput(invalid);
    assert.equal((await invoke(['--dry-run'])).body.error.code,'INPUT');
  }
  s.writeInput({...input,subject:'  '});
  assert.equal((await confirm(await preview())).body.ok,false);
  assert.equal(requests.length,0);
  s.writeInput(input);
  const created=await confirm(plan);
  assert.equal(created.code,0); assert.equal(created.body.ok,true); assert.equal(created.body.data.issue.id,99);
  assert.deepEqual(requests,[{method:'POST',url:'/redmine/issues.json',key:'offline-fixture',body:{issue:{project_id:'1',subject:input.subject,description:input.description,tracker_id:'2',assigned_to_id:'3',status_id:'4',priority_id:'5',fixed_version_id:'6',parent_issue_id:'7'}}}]);
  s.writeInput({resource:'issue',projectId:1,subject:'minimal'});
  const minimal=await preview();
  assert.equal((await confirm(minimal)).body.ok,true);
  assert.deepEqual(requests[1].body,{issue:{project_id:'1',subject:'minimal'}});
  status=422; result={errors:['server-private-secret', '分支名称 不能为空', "Assigned to can't be blank",
    'Token private is invalid', 'Subject is invalid: private', {message:'private'}]};
  const rejected=await confirm(minimal);
  assert.equal(rejected.body.ok,false);
  assert.match(rejected.body.stderr,/422 .*分支名称 不能为空; Assigned to can't be blank/);
  assert.doesNotMatch(JSON.stringify(rejected),/private/);
  assert.equal(requests.length,3);
  status=201; result={issue:{}};
  const unknown=await confirm(minimal);
  assert.equal(unknown.body.ok,false); assert.equal(unknown.body.outcome,'unknown');
  assert.equal(requests.length,4);
});

test('Redmine issue creation options and custom fields follow project and tracker metadata', async t => {
  const s=setup(t); s.invoke(['init','--yes']);
  const bug={id:2,name:'Bug'}, task={id:3,name:'Task'};
  const choices=(...values)=>values.map(value=>({value,label:value}));
  const fields=[
    {id:11,name:'严重级别',trackers:[bug],is_required:true,possible_values:choices('Normal','Major')},
    {id:12,name:'分支名称',trackers:[bug],is_required:true},
    {id:13,name:'Storage测试类型',trackers:[bug],is_required:true,default_value:'标准存储池',possible_values:choices('标准存储池')},
    {id:14,name:'Data',trackers:[bug],multiple:true,possible_values:choices('Oracle','MySQL')},
    {id:15,name:'Task field',trackers:[task]},
    {id:16,name:'Other project field',trackers:[bug]},
  ];
  const versions=[
    {id:101,name:'8.0:Closed',status:'closed',due_date:'2026-01-01'},
    {id:102,name:'8.0:Later',status:'open',due_date:'2026-03-01'},
    {id:103,name:'8.0:Earlier',status:'open',due_date:'2026-02-01'},
    {id:104,name:'8.0:Undated',status:'open'},
    {id:105,name:'9.0:Other',status:'open',due_date:'2026-01-01'},
  ];
  let fieldStatus=200, versionStatus=200, omitFields=false;
  const writes=[];
  const server=http.createServer(async (request,response)=>{
    let result;
    const url=new URL(request.url,'http://localhost');
    if(request.method==='POST' && url.pathname==='/redmine/issues.json') {
      let body=''; for await(const chunk of request) body+=chunk;
      writes.push(JSON.parse(body)); response.statusCode=201; result={issue:{id:77}};
    } else if(request.method==='GET' && url.pathname==='/redmine/issues/77.json') {
      result={issue:{id:77,custom_fields:omitFields ? [] : writes.at(-1).issue.custom_fields}};
    } else if(request.method==='GET' && url.pathname==='/redmine/projects/1.json' && url.searchParams.get('include')==='trackers,issue_custom_fields') {
      result={project:{id:1,name:'ExampleApp',identifier:'example-app',trackers:[bug,task],issue_custom_fields:fields.slice(0,5).map(({id,name})=>({id,name}))}};
    } else if(request.method==='GET' && url.pathname==='/redmine/custom_fields.json') {
      response.statusCode=fieldStatus;
      result={custom_fields:fields};
    } else if(request.method==='GET' && url.pathname==='/redmine/projects/1/versions.json') {
      response.statusCode=versionStatus;
      result={versions};
    } else { response.statusCode=404; result={}; }
    response.setHeader('Content-Type','application/json'); response.end(JSON.stringify(result));
  });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const baseUrl=`http://127.0.0.1:${server.address().port}/redmine/`;
  const env={...s.env,REDMINE_BASE_URL:baseUrl,REDMINE_API_KEY:'offline-fixture'};
  async function invoke(action,input,extra=[]) {
    const child=spawn(process.execPath,[executable,'run','redmine',action,'--input',s.writeInput(input),...extra],{cwd:s.root,env,stdio:['ignore','pipe','pipe']});
    let text=''; child.stdout.on('data',chunk=>text+=chunk); await once(child,'close');
    return JSON.parse(text);
  }
  const options=await invoke('read',{resource:'issue-fields',projectId:1,trackerId:2});
  assert.equal(options.ok,true);
  assert.equal(options.data.field_scope,'tracker');
  assert.deepEqual(options.data.custom_fields,fields.slice(0,4));
  assert.deepEqual(options.data.open_versions.map(v=>v.id),[105,103,102,104]);
  assert.equal(options.data.recommended_fixed_version_id,103);
  const lookup=field=>invoke('read',{resource:'issue-fields',projectId:1,trackerId:2,field});
  assert.deepEqual((await lookup('11')).data.custom_fields,[fields[0]]);
  assert.deepEqual((await lookup(' 分支 ')).data.custom_fields,[fields[1]]);
  assert.equal((await lookup('15')).ok,false); // Task only
  assert.equal((await lookup('Other project')).ok,false);
  const originalName=fields[3].name;
  fields[3].name=' 分支名称补充 ';
  assert.deepEqual((await lookup('分支名称')).data.custom_fields,[fields[1]]);
  assert.deepEqual((await lookup('分支名称补充')).data.custom_fields,[fields[3]]);
  const ambiguous=await lookup('分支');
  assert.equal(ambiguous.ok,false);
  assert.match(ambiguous.stderr,/12: 分支名称.*14: 分支名称补充/);
  fields[3].name=originalName;
  const taskOptions=await invoke('read',{resource:'issue-fields',projectId:1,trackerId:3});
  assert.deepEqual(taskOptions.data.custom_fields,[fields[4]]); assert.equal(taskOptions.data.recommended_fixed_version_id,null);
  assert.equal((await invoke('read',{resource:'issue-fields',projectId:1,trackerId:999})).ok,false);
  const description='h2. 一、Bug 现象\n\n<pre>模拟日志 & 特殊字符</pre>\n';
  const descriptionFile=path.join(s.root,'bug.textile'), customFieldsFile=path.join(s.root,'fields.json');
  const customFields=[{id:11,value:'Normal'},{id:12,value:'master'},{id:14,value:['Oracle','MySQL']}];
  fs.writeFileSync(descriptionFile,description); fs.writeFileSync(customFieldsFile,JSON.stringify(customFields));
  const input={resource:'issue',projectId:1,trackerId:2,subject:'【模拟】缺陷',descriptionFile,customFieldsFile,fixedVersionId:103};
  async function preview(value=input) { const result=await invoke('create',value,['--dry-run']); assert.equal(result.ok,true); return result.data; }
  async function confirm(plan,value=input) { return invoke('create',value,['--confirm',plan.confirmation]); }
  const plan=await preview();
  assert(plan.files.descriptionFile.sha256); assert(plan.files.customFieldsFile.sha256);
  fs.writeFileSync(descriptionFile,'changed');
  assert.equal((await confirm(plan)).error.code,'CONFIRMATION');
  fs.writeFileSync(descriptionFile,description);
  fs.writeFileSync(customFieldsFile,JSON.stringify([{id:11,value:'Major'},{id:12,value:'master'}]));
  assert.equal((await confirm(plan)).error.code,'CONFIRMATION');
  for(const invalid of [[],[{id:11,value:'normal'},customFields[1]],[...customFields,customFields[0]],[...customFields,{id:15,value:'wrong tracker'}],[...customFields,{id:16,value:'wrong project'}],[...customFields.slice(0,2),{id:14,value:'Oracle'}]]) {
    fs.writeFileSync(customFieldsFile,JSON.stringify(invalid));
    assert.equal((await confirm(await preview())).ok,false);
  }
  fs.writeFileSync(customFieldsFile,'not json');
  assert.equal((await confirm(await preview())).ok,false);
  fs.writeFileSync(customFieldsFile,JSON.stringify(customFields));
  const closed={...input,fixedVersionId:101};
  assert.equal((await confirm(await preview(closed),closed)).ok,false);
  const both={...input,description:'conflict'};
  assert.equal((await confirm(await preview(both),both)).ok,false);
  fieldStatus=500;
  assert.equal((await confirm(plan)).ok,false);
  fieldStatus=403;
  const limited=await lookup('11');
  assert.equal(limited.data.field_scope,'project');
  assert.deepEqual(limited.data.custom_fields,[{id:11,name:'严重级别'}]);
  versionStatus=403;
  assert.equal((await confirm(plan)).ok,false);
  versionStatus=200;
  const scoped=await invoke('read',{resource:'versions',projectId:1});
  assert.equal(scoped.ok,true);
  assert.deepEqual(Object.values(scoped.data.versions),versions);
  assert.equal((await confirm(await preview(closed),closed)).ok,false);
  for(const invalid of [[{id:16,value:'other project'}],[customFields[0],customFields[0]]]) {
    fs.writeFileSync(customFieldsFile,JSON.stringify(invalid));
    assert.equal((await confirm(await preview())).ok,false);
  }
  fs.writeFileSync(customFieldsFile,JSON.stringify(customFields));
  assert.equal(writes.length,0);
  assert.equal((await confirm(plan)).ok,true);
  assert.deepEqual(writes[0].issue.custom_fields,customFields);
  omitFields=true;
  const mismatch=await confirm(plan);
  assert.equal(mismatch.ok,false);
  assert.match(mismatch.stderr,/Created issue #77.*custom field 11.*Do not submit again/);
  assert.equal(writes.length,2);
  writes.length=0;
  omitFields=false;
  fieldStatus=200;
  // A newly recommended version must not change the approved version ID.
  versions.push({id:106,name:'8.0:New',status:'open',due_date:'2026-01-01'});
  const created=await confirm(plan);
  assert.equal(created.ok,true); assert.equal(created.data.issue.id,77); assert.equal(created.data.issue_url,`${baseUrl}issues/77`);
  assert.deepEqual(writes,[{issue:{project_id:'1',tracker_id:'2',subject:input.subject,description,fixed_version_id:'103',custom_fields:customFields}}]);
});

test('Redmine update and reply send only approved changes and verify the 204 write by reading back',async t=>{
  const s=setup(t); s.invoke(['init','--yes']);
  const writes=[];
  const issue={id:17,project:{id:1},tracker:{id:2},subject:'before',status:{id:1},assigned_to:{id:3},custom_fields:[{id:11,value:'old'},{id:12,value:'preserved'}],journals:[{id:1,notes:'old reply'}]};
  let ignore=false, reject=false;
  const server=http.createServer(async (request,response)=>{
    let result;
    const url=new URL(request.url,'http://localhost');
    if(url.pathname==='/redmine/issues/17.json' && request.method==='GET') result={issue};
    else if(url.pathname==='/redmine/issues/17.json' && request.method==='PUT') {
      let raw=''; for await(const chunk of request) raw+=chunk;
      const {issue:changes}=JSON.parse(raw); writes.push(changes);
      if(reject) {response.writeHead(422);response.end('private server error');return;}
      if(!ignore) {
        if(changes.subject!==undefined) issue.subject=changes.subject;
        if(changes.status_id!==undefined) issue.status={id:Number(changes.status_id)};
        if(changes.assigned_to_id!==undefined) issue.assigned_to={id:Number(changes.assigned_to_id)};
        for(const field of changes.custom_fields||[]) issue.custom_fields.find(f=>f.id===field.id).value=field.value;
        if(changes.notes!==undefined) issue.journals.push({id:issue.journals.length+1,notes:changes.notes});
      }
      response.writeHead(204);response.end();return;
    } else if(url.pathname==='/redmine/projects/1.json') result={project:{id:1,trackers:[{id:2,name:'Task'}],issue_custom_fields:[{id:11},{id:12}]}};
    else if(url.pathname==='/redmine/custom_fields.json') result={custom_fields:[{id:11,name:'Field',trackers:[{id:2}]},{id:12,name:'Required',is_required:true,trackers:[{id:2}]}]};
    else if(url.pathname==='/redmine/projects/1/versions.json') result={versions:[]};
    else {response.statusCode=404;result={};}
    response.setHeader('Content-Type','application/json');response.end(JSON.stringify(result));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const baseUrl=`http://127.0.0.1:${server.address().port}/redmine/`;
  const env={...s.env,REDMINE_BASE_URL:baseUrl,REDMINE_API_KEY:'offline-fixture'};
  async function invoke(action,input,extra=[]) {
    const child=spawn(process.execPath,[executable,'run','redmine',action,'--input',s.writeInput(input),...extra],{cwd:s.root,env,stdio:['ignore','pipe','pipe']});
    let text='';child.stdout.on('data',chunk=>text+=chunk);await once(child,'close');return JSON.parse(text);
  }
  async function preview(action,input) {const result=await invoke(action,input,['--dry-run']);assert.equal(result.ok,true);assert.equal(result.data.effect,'remote-write');return result.data;}
  async function confirm(action,input,plan) {return invoke(action,input,['--confirm',plan.confirmation]);}
  const update={resource:'issue',issueId:17,subject:'修改之后',statusId:4,assignedToId:9};
  const plan=await preview('update',update);
  assert.equal((await invoke('update',update)).error.code,'CONFIRMATION');
  assert.equal((await confirm('update',{...update,statusId:5},plan)).error.code,'CONFIRMATION');
  assert.equal((await confirm('update',{resource:'issue',issueId:17},await preview('update',{resource:'issue',issueId:17}))).ok,false);
  assert.equal(writes.length,0);
  const updated=await confirm('update',update,plan);
  assert.equal(updated.ok,true);assert.equal(updated.data.issue.status.id,4);assert.equal(updated.data.issue_url,`${baseUrl}issues/17`);
  assert.deepEqual(writes,[{subject:update.subject,status_id:'4',assigned_to_id:'9'}]);
  const notesFile=path.join(s.root,'reply.txt'), notes='h3. 修改说明\n\n* 已修复。\n';
  fs.writeFileSync(notesFile,notes);
  const reply={resource:'reply',issueId:17,notesFile};const replyPlan=await preview('create',reply);
  fs.writeFileSync(notesFile,'changed');assert.equal((await confirm('create',reply,replyPlan)).error.code,'CONFIRMATION');
  fs.writeFileSync(notesFile,notes);
  assert.equal((await invoke('create',{...reply,statusId:7},['--dry-run'])).error.code,'INVALID');
  for(const invalid of [{resource:'reply',issueId:17},{resource:'reply',issueId:17,notes:'  '},{...reply,notes:'both'}]) assert.equal((await confirm('create',invalid,await preview('create',invalid))).ok,false);
  assert.equal(writes.length,1);
  const replied=await confirm('create',reply,replyPlan);
  assert.equal(replied.ok,true);assert.equal(replied.data.journal_id,2);assert.deepEqual(writes[1],{notes});assert.equal(replied.data.issue.status.id,4);
  const customFieldsFile=path.join(s.root,'fields.json');fs.writeFileSync(customFieldsFile,JSON.stringify([{id:11,value:'new'}]));
  const combined={resource:'issue',issueId:17,customFieldsFile,statusId:6,notes:'交接'};
  const combinedResult=await confirm('update',combined,await preview('update',combined));
  assert.equal(combinedResult.ok,true);assert.equal(combinedResult.data.journal_id,3);assert.deepEqual(writes[2],{status_id:'6',notes:'交接',custom_fields:[{id:11,value:'new'}]});assert.equal(issue.custom_fields[1].value,'preserved');
  ignore=true;
  const ignored=await confirm('create',reply,replyPlan);
  assert.equal(ignored.ok,false);assert.equal(ignored.outcome,'unknown');assert.equal(writes.length,4);
  const ignoredUpdate=await confirm('update',update,plan);
  assert.equal(ignoredUpdate.ok,false);assert.equal(writes.length,5);
  reject=true;
  const rejected=await confirm('create',reply,replyPlan);
  assert.equal(rejected.ok,false);assert(!JSON.stringify(rejected).includes('private server error'));assert.equal(writes.length,6);
});

test('info and doctor include dependencies from action variants', t => {
  const s = setup(t);
  const plugin = s.plugin('variants', { actions: {
    probe: {
      description: 'probe', program: 'node', script: 'script.mjs', args: [], parameters: {},
      effect: 'read', output: 'json', exitCodes: { '0': 'ok' }, commands: [],
      environment: ['BASE_KEY'], timeoutMs: 10000,
      variants: {
        one: { args: [], parameters: {}, environment: ['VARIANT_KEY'] },
        two: { args: [], parameters: {} }
      }
    }
  } });
  s.register(plugin);
  const env = { ...s.env, BASE_KEY: '', VARIANT_KEY: '' };
  const sorted = value => [...value].sort();
  const base = s.invoke(['doctor', 'variants', 'probe'], { env });
  assert.equal(base.status, 1);
  assert.deepEqual(sorted(base.data.tools[0].missing.probe), ['environment:BASE_KEY', 'environment:VARIANT_KEY']);
  const variant = s.invoke(['doctor', 'variants', 'probe.one'], { env });
  assert.deepEqual(variant.data.tools[0].missing, { 'probe.one': ['environment:VARIANT_KEY'] });
  const inherited = s.invoke(['doctor', 'variants', 'probe.two'], { env });
  assert.deepEqual(inherited.data.tools[0].missing, { 'probe.two': ['environment:BASE_KEY'] });
  const index = s.invoke(['info', 'variants'], { env });
  assert.deepEqual(sorted(index.data.dependencies.probe), ['environment:BASE_KEY', 'environment:VARIANT_KEY']);
  const selected = s.invoke(['info', 'variants', 'probe'], { env });
  assert.deepEqual(sorted(selected.data.dependencies.probe), ['environment:BASE_KEY', 'environment:VARIANT_KEY']);
});
