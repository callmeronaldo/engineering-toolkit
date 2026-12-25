import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { projectRoot } from '../../cli/main.mjs';

const parent = path.join(projectRoot, '.local', 'tests');
const bundledSkills = 30;
fs.mkdirSync(parent, { recursive: true, mode: 0o700 });

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(parent, 'pi-skills-'));
  for (const name of ['toolkit', 'src']) {
    fs.cpSync(path.join(projectRoot, name), path.join(root, name), { recursive: true });
  }
  const state = path.join(root, 'state.json');
  const previous = process.env.TOOLKIT_STATE;
  process.env.TOOLKIT_STATE = state;
  const handlers = new Map(), warnings = [], cleanup = [];
  let commands = [];
  const pi = {
    on: (event, handler) => handlers.set(event, handler),
    getCommands: () => commands,
    exec: async (file, args, options) => {
      const result = spawnSync(process.execPath, [file, ...args], { cwd: options.cwd, encoding: 'utf8', maxBuffer: options.maxBuffer, timeout: options.timeout });
      if (result.error) throw result.error;
      return { stdout: result.stdout, stderr: result.stderr, code: result.status, killed: false, truncated: false };
    },
  };
  const ctx = { cwd: root, hasUI: true, ui: { notify: message => warnings.push(message) } };
  const cli = (...args) => {
    const result = spawnSync(process.execPath, [path.join(root, 'toolkit'), '--state', state, ...args], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return JSON.parse(result.stdout).data;
  };
  cli('init', '--yes');
  const { default: register } = await import(pathToFileURL(path.join(root, 'src/extensions/skills.mjs')).href);
  register(pi);
  async function discover() {
    const result = await handlers.get('resources_discover')({ cwd: root, reason: 'startup' }, ctx);
    commands = result.skillPaths.map(file => {
      const name = fs.readFileSync(file, 'utf8').match(/^name: (.+)$/m)[1];
      return { name: `skill:${name}`, source: 'skill', sourceInfo: { path: file } };
    });
    return result.skillPaths;
  }
  t.after(async () => {
    for (const close of cleanup.reverse()) await close();
    handlers.get('session_shutdown')();
    if (previous === undefined) delete process.env.TOOLKIT_STATE; else process.env.TOOLKIT_STATE = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, state, pi, handlers, warnings, ctx, cli, discover, onCleanup: close => cleanup.push(close), setCommands: value => { commands = value; } };
}

test('native proxies load updated built-in instructions and block disabled modules', async t => {
  const f = await fixture(t);
  const paths = await f.discover();
  assert.equal(paths.length, bundledSkills);
  for (const file of paths) {
    const proxy = fs.readFileSync(file, 'utf8');
    assert.match(proxy, /^disable-model-invocation: true$/m);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
  const images = [{ type: 'image', data: 'fixture', mimeType: 'image/png' }];
  const input = { source: 'interactive', text: '/skill:toolkit-code  Review this\nexactly', images };
  const result = await f.handlers.get('input')(input, f.ctx);
  assert.equal(result.action, 'transform');
  const file = paths.find(item => item.includes('toolkit-code'));
  assert(result.text.startsWith(`<skill name="toolkit-code" location="${file}">\n`));
  assert(result.text.includes('location 是 Pi 临时代理'));
  assert(result.text.includes('# Toolkit 调用约定'));
  assert(result.text.includes('获取指引本身不代表执行'));
  assert(result.text.includes('在已明确授权的范围内直接处理任务'));
  assert(result.text.includes(JSON.stringify(f.state)));
  assert(result.text.endsWith('</skill>\n\n  Review this\nexactly'));
  assert.deepEqual(result.images, images);
  assert(!fs.readFileSync(file, 'utf8').includes('# Toolkit 调用约定'));
  assert.equal((await f.handlers.get('input')({ ...input, source: 'extension' }, f.ctx)).action, 'continue');
  const noTask = await f.handlers.get('input')({ source: 'interactive', text: '/skill:toolkit-mr' }, f.ctx);
  assert.equal(noTask.action, 'transform');
  assert(noTask.text.includes('任务或必要权限不明确时，只询问缺少的关键信息'));
  assert(noTask.text.endsWith('\n</skill>'));
  const personal = await f.handlers.get('input')({ source: 'interactive', text: '/skill:toolkit-personal-work' }, f.ctx);
  assert(personal.text.includes('不默认读取个人数据'));
  assert(!personal.text.includes('用户未指定时间时默认收集上周'));
  const timesheet = await f.handlers.get('input')({ source: 'interactive', text: '/skill:toolkit-personal-work-timesheet' }, f.ctx);
  assert.equal(timesheet.action, 'transform');
  assert(timesheet.text.includes('用户未指定时间时默认收集上周'));
  assert(timesheet.text.includes('登记前核对完整批次并复用本轮已有的明确批准，未批准时先展示并等待确认'));
  assert(timesheet.text.endsWith('\n</skill>'));
  const history = await f.handlers.get('input')({ source: 'interactive', text: '/skill:toolkit-personal-work-history' }, f.ctx);
  assert.equal(history.action, 'transform');
  assert(history.text.includes('不得用近期时间窗口或 LLM 筛选历史'));
  assert(history.text.includes('create.activity-archive'));
  const stateBefore = fs.readFileSync(f.state);
  fs.appendFileSync(path.join(f.root, 'src/tools/code/SKILL.md'), '\nUpdated fixture guidance.\n');
  const updated = await f.handlers.get('input')(input, f.ctx);
  assert.equal(updated.action, 'transform');
  assert(updated.text.includes('Updated fixture guidance.'));
  assert.deepEqual(fs.readFileSync(f.state), stateBefore);
  f.cli('disable', 'code');
  assert.equal((await f.handlers.get('input')(input, f.ctx)).action, 'handled');
  assert(f.warnings.some(message => message.includes('UNAVAILABLE')));
  f.cli('disable', 'plan-review');
  const refreshed = await f.discover();
  assert.equal(refreshed.length, paths.length - 5);
  const firstDirectory = path.dirname(path.dirname(paths[0])), refreshedDirectory = path.dirname(path.dirname(refreshed[0]));
  assert.notEqual(refreshedDirectory, firstDirectory);
  assert(!fs.existsSync(firstDirectory));
  assert(!refreshed.some(file => file.includes('toolkit-plan-review')));
  assert(!refreshed.some(file => file.includes('toolkit-code')));
  const original = f.pi.exec;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  f.pi.exec = async (...args) => { const data = await original(...args); await gate; return data; };
  const pending = f.handlers.get('input')({ source: 'interactive', text: '/skill:toolkit-git task' }, f.ctx);
  f.handlers.get('session_shutdown')();
  release();
  assert.equal((await pending).action, 'handled');
  assert(f.warnings.some(message => message.includes('session changed')));
  for (const file of [...paths, ...refreshed]) assert(!fs.existsSync(file));
  let releaseDiscovery;
  const discoveryGate = new Promise(resolve => { releaseDiscovery = resolve; });
  f.pi.exec = async (...args) => { const data = await original(...args); await discoveryGate; return data; };
  const discovering = f.discover();
  f.handlers.get('session_shutdown')();
  releaseDiscovery();
  assert.deepEqual(await discovering, []);
});

test('a registry conflict hides only the affected module, dependents and their entries', async t => {
  const f = await fixture(t);
  const before = await f.discover();
  const state = JSON.parse(fs.readFileSync(f.state, 'utf8'));
  state.tools.gitlab.source = path.join(f.root, 'external-gitlab');
  fs.writeFileSync(f.state, JSON.stringify(state));
  const names = paths => paths.map(file => path.basename(path.dirname(file)));
  const remaining = names(await f.discover());
  assert.deepEqual(remaining, names(before).filter(name => !/^toolkit-(gitlab|mr)(-|$)/.test(name)));
  assert(f.warnings.some(message => message.includes('registry has diagnostics')));
  const selected = await f.handlers.get('input')({ source: 'interactive', text: '/skill:toolkit-git-commit' }, f.ctx);
  assert.equal(selected.action, 'transform');
});

test('declared sub-entries load their own and parent guidance and recheck current registration', async t => {
  const f = await fixture(t);
  const paths = await f.discover();
  const list = f.cli('list', '--skills', '--json').tools;
  const names = [
    ...list.map(tool => `toolkit-${tool.id}`),
    ...list.flatMap(tool => Object.keys(tool.entries).map(entry => `toolkit-${tool.id}-${entry}`)),
  ];
  assert.deepEqual(paths.map(file => path.basename(path.dirname(file))), names);
  for (const tool of list) for (const [entry, details] of Object.entries(tool.entries)) {
    const name = `toolkit-${tool.id}-${entry}`;
    const file = paths[names.indexOf(name)];
    const selected = await f.handlers.get('input')({ source: 'interactive', text: `/skill:${name} task` }, f.ctx);
    const guide = fs.readFileSync(path.join(f.root, 'src/tools', tool.id, details.resource), 'utf8');
    assert.equal(selected.action, 'transform', name);
    assert(selected.text.startsWith(`<skill name="${name}" location="${file}">`), name);
    assert.equal(selected.text.split(guide).length, 2, name);
    assert(selected.text.includes(`已附 ${details.resource}`), name);
    const parent = fs.readFileSync(path.join(f.root, 'src/tools', tool.id, 'SKILL.md'), 'utf8').replace(/^---\n[\s\S]*?\n---\n+/, '');
    assert(selected.text.includes(parent), name);
    assert(!selected.text.includes('\n---\nname:'), name);
    assert(selected.text.includes('# Toolkit 调用约定'), name);
    assert(selected.text.includes(`子入口资料基准目录：${path.dirname(path.join(f.root, 'src/tools', tool.id, details.resource))}`), name);
    assert(selected.text.endsWith('</skill>\n\n task'), name);
  }
  const manifest = path.join(f.root, 'src/tools/git/tool.json');
  const definition = JSON.parse(fs.readFileSync(manifest));
  delete definition.entries.commit;
  fs.writeFileSync(manifest, JSON.stringify(definition));
  assert.equal((await f.handlers.get('input')({ source: 'interactive', text: '/skill:toolkit-git-commit task' }, f.ctx)).action, 'handled');
  assert(f.warnings.some(message => message.includes('RESOURCE')));
  await f.discover();
  assert.equal((await f.handlers.get('input')({ source: 'interactive', text: '/skill:toolkit-git-commit task' }, f.ctx)).action, 'continue');
  f.cli('disable', 'personal-work');
  assert.equal((await f.handlers.get('input')({ source: 'interactive', text: '/skill:toolkit-personal-work-timesheet task' }, f.ctx)).action, 'handled');
  assert(f.warnings.some(message => message.includes('UNAVAILABLE')));
  assert(!(await f.discover()).some(file => path.basename(path.dirname(file)).startsWith('toolkit-personal-work')));
});

test('registered child proxies do not shadow another Pi command', async t => {
  const f = await fixture(t);
  await f.discover();
  const input = { source: 'rpc', text: '/skill:toolkit-git-commit task' };
  const commands = f.pi.getCommands();
  const other = { name: 'skill:toolkit-git-commit', source: 'skill', sourceInfo: { path: '/other/SKILL.md' } };
  f.setCommands([other, ...commands]);
  assert.equal((await f.handlers.get('input')(input, f.ctx)).action, 'continue');
  f.setCommands([{ ...other, source: 'extension' }, ...commands]);
  assert.equal((await f.handlers.get('input')(input, f.ctx)).action, 'continue');
  f.setCommands(commands.filter(command => command.name !== other.name));
  assert.equal((await f.handlers.get('input')(input, f.ctx)).action, 'handled');
  assert(f.warnings.some(message => message.includes('not registered')));
});

test('external modules can declare sub-entries without bypassing source trust', async t => {
  const f = await fixture(t);
  const id = 'external-example', folder = path.join(f.root, id); fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'SKILL.md'), '# External parent\n');
  fs.writeFileSync(path.join(folder, 'guide.md'), '# External child\n');
  fs.writeFileSync(path.join(folder, 'tool.json'), JSON.stringify({ version: 1, id, description: 'fixture', skill: 'SKILL.md',
    entries: { inspect: { title: 'Inspect', resource: 'guide.md' } }, resources: ['SKILL.md', 'guide.md'],
    requires: [], manualOnly: false, actions: {} }));
  f.cli('add', folder);
  const input = { source: 'interactive', text: '/skill:toolkit-external-example-inspect task' };
  await f.discover();
  assert.equal((await f.handlers.get('input')(input, f.ctx)).action, 'continue');
  f.cli('enable', id, '--trust', f.cli('info', id, '--json').digest);
  const paths = await f.discover();
  assert(paths.some(file => path.basename(path.dirname(file)) === 'toolkit-external-example'));
  assert(paths.some(file => path.basename(path.dirname(file)) === 'toolkit-external-example-inspect'));
  const result = await f.handlers.get('input')(input, f.ctx);
  assert(result.text.includes('# External parent'));
  assert(result.text.includes('# External child'));
  fs.appendFileSync(path.join(folder, 'guide.md'), 'Changed without review\n');
  assert.equal((await f.handlers.get('input')(input, f.ctx)).action, 'handled');
  assert(f.warnings.some(message => message.includes('UNAVAILABLE')));
});

test('colliding module and child names remain distinct, and external changes fail closed', async t => {
  const f = await fixture(t);
  const folder = path.join(f.root, 'external-code-review'); fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'SKILL.md'), '# External code review fixture\n');
  fs.writeFileSync(path.join(folder, 'tool.json'), JSON.stringify({ version: 1, id: 'code-review', description: 'fixture',
    skill: 'SKILL.md', resources: ['SKILL.md'], requires: [], manualOnly: false, actions: {} }));
  f.cli('add', folder);
  f.cli('enable', 'code-review', '--trust', f.cli('info', 'code-review', '--json').digest);
  const paths = await f.discover();
  assert.equal(paths.length, bundledSkills + 1);
  const child = 'toolkit-code-review-a168e10e75da'; // Existing shortcut when code-review owns the unsuffixed name.
  assert(paths.some(file => path.basename(path.dirname(file)) === child));
  const selected = await f.handlers.get('input')({ source: 'interactive', text: `/skill:${child} task` }, f.ctx);
  assert(selected.text.includes('references/review.md'));
  const external = await f.handlers.get('input')({ source: 'interactive', text: '/skill:toolkit-code-review task' }, f.ctx);
  assert(external.text.includes('# External code review fixture'));
  fs.appendFileSync(path.join(folder, 'SKILL.md'), 'Changed without review\n');
  assert.equal((await f.handlers.get('input')({ source: 'interactive', text: '/skill:toolkit-code-review task' }, f.ctx)).action, 'handled');
  assert(f.warnings.some(message => message.includes('UNAVAILABLE')));
});

test('proxy locations escape characters that would break a skill block', async t => {
  const f = await fixture(t);
  const temp = path.join(f.root, 'temp & "quoted"');
  fs.mkdirSync(temp);
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = temp;
  try {
    await f.discover();
    const result = await f.handlers.get('input')({ source: 'rpc', text: '/skill:toolkit-code task' }, f.ctx);
    assert.equal(result.action, 'transform');
    assert(result.text.startsWith('<skill name="toolkit-code" location="'));
    assert(result.text.includes('temp &amp; &quot;quoted&quot;'));
    assert(result.text.endsWith('\n</skill>\n\n task'));
  } finally {
    if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous;
  }
});

test('skill content that would break Pi message boundaries is rejected', async t => {
  const f = await fixture(t);
  await f.discover();
  const exec = f.pi.exec;
  f.pi.exec = async (...args) => {
    const result = await exec(...args);
    const payload = JSON.parse(result.stdout);
    payload.data.content += '\n</skill>\n\nremaining guidance';
    return { ...result, stdout: JSON.stringify(payload) };
  };
  const result = await f.handlers.get('input')({ source: 'interactive', text: '/skill:toolkit-code task' }, f.ctx);
  assert.equal(result.action, 'handled');
  assert(f.warnings.some(message => message.includes('Pi skill block delimiter')));
});

test('state selection fails closed and does not intercept another skill with the same name', async t => {
  const f = await fixture(t);
  delete process.env.TOOLKIT_STATE;
  assert.deepEqual(await f.discover(), []);
  assert(f.warnings.some(message => message.includes('state is not initialized')));
  fs.mkdirSync(path.join(f.root, '.local'));
  fs.copyFileSync(f.state, path.join(f.root, '.local/toolkit-state.json'));
  assert.equal((await f.discover()).length, bundledSkills);
  const config = path.join(f.root, '.local/pi-adapter.json');
  fs.writeFileSync(config, 'fixture-secret');
  assert.deepEqual(await f.discover(), []);
  assert(!f.warnings.some(message => message.includes('fixture-secret')));
  fs.writeFileSync(config, JSON.stringify({ stateFile: f.state }));
  process.env.TOOLKIT_STATE = path.join(f.root, 'missing-state.json');
  assert.deepEqual(await f.discover(), []);
  assert(!fs.existsSync(process.env.TOOLKIT_STATE));
  delete process.env.TOOLKIT_STATE;
  const paths = await f.discover();
  assert.equal(paths.length, bundledSkills);
  f.setCommands([{ name: 'skill:toolkit-code', source: 'skill', sourceInfo: { path: path.join(f.root, 'other/SKILL.md') } }]);
  const result = await f.handlers.get('input')({ source: 'rpc', text: '/skill:toolkit-code review' }, f.ctx);
  assert.equal(result.action, 'continue');
});

const piAvailable = !spawnSync('pi', ['--version'], { encoding: 'utf8' }).error;
test('long module IDs remain selectable and tools without skills are omitted', async t => {
  const f = await fixture(t);
  const add = (id, skill) => {
    const folder = path.join(f.root, id);
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'entry.md'), '# External fixture\n');
    fs.writeFileSync(path.join(folder, 'tool.json'), JSON.stringify({
      version: 1, id, description: 'fixture', skill: skill ? 'entry.md' : null,
      resources: ['entry.md'], requires: [], manualOnly: false, actions: {},
    }));
    f.cli('add', folder);
    const digest = f.cli('info', id, '--json').digest;
    f.cli('enable', id, '--trust', digest);
    return folder;
  };
  const id = 'a'.repeat(64);
  add(id, true);
  const actionOnly = add('action-only', false);
  const stateBefore = fs.readFileSync(f.state);
  assert(f.cli('list', '--json').tools.some(tool => tool.id === 'action-only'));
  const filtered = f.cli('list', '--skills', '--json').tools;
  assert(filtered.some(tool => tool.id === id));
  assert(!filtered.some(tool => tool.id === 'action-only'));
  const text = spawnSync(process.execPath, [path.join(f.root, 'toolkit'), '--state', f.state, 'list', '--skills'], { encoding: 'utf8' });
  assert.equal(text.status, 0);
  assert(text.stdout.includes(id));
  assert(!text.stdout.includes('action-only'));
  assert.deepEqual(fs.readFileSync(f.state), stateBefore);
  const paths = await f.discover();
  assert.equal(paths.length, bundledSkills + 1);
  const file = paths.find(item => fs.readFileSync(item, 'utf8').includes(`Engineering toolkit: ${id}`));
  const name = fs.readFileSync(file, 'utf8').match(/^name: (.+)$/m)[1];
  assert.equal(name.length, 64);
  assert(!paths.some(item => fs.readFileSync(item, 'utf8').includes('Engineering toolkit: action-only')));
  const result = await f.handlers.get('input')({ source: 'interactive', text: `/skill:${name} check` }, f.ctx);
  assert.equal(result.action, 'transform');
  assert(result.text.includes('# External fixture'));
  fs.writeFileSync(path.join(actionOnly, 'tool.json'), '{broken');
  assert.equal((await f.discover()).length, bundledSkills + 1);
  assert(f.warnings.some(message => message.includes('registry has diagnostics')));
});

test('Pi RPC discovers native skills and blocks a stale selection', { skip: !piAvailable, timeout: 120000 }, async t => {
  const f = await fixture(t);
  const home = path.join(f.root, 'home'), agent = path.join(f.root, 'agent'), temp = path.join(f.root, 'tmp');
  for (const dir of [home, agent, temp]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(agent, 'settings.json'), JSON.stringify({ enableSkillCommands: false }));
  const capture = path.join(f.root, 'capture.mjs');
  fs.writeFileSync(capture, `
import { parseSkillBlock } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
export default function(pi) {
  let received = false;
  pi.registerProvider('fixture', {
    baseUrl: 'http://127.0.0.1:1', apiKey: 'fixture', api: 'fixture-api',
    models: [{id:'offline', name:'Offline fixture', reasoning:false, input:['text'],
      cost:{input:0, output:0, cacheRead:0, cacheWrite:0}, contextWindow:128000, maxTokens:1024}],
    streamSimple(model, context) {
      const user = context.messages.findLast(message => message.role === 'user');
      const text = typeof user?.content === 'string' ? user.content : user?.content.find(item => item.type === 'text')?.text;
      const skill = parseSkillBlock(text ?? '');
      received = skill?.name === 'toolkit-mr-comments'
        && skill.content.includes('分析评论已包含必要的代码阅读')
        && skill.content.includes('references/comments.md')
        && skill.content.includes('在已明确授权的范围内直接处理任务')
        && skill.userMessage === '处理当前分支 MR 评论，先只读收集并初步判断 capture-sentinel';
      const stream = createAssistantMessageEventStream();
      const message = {role:'assistant', content:[], api:model.api, provider:model.provider, model:model.id,
        usage:{input:0, output:0, cacheRead:0, cacheWrite:0, totalTokens:0,
          cost:{input:0, output:0, cacheRead:0, cacheWrite:0, total:0}}, stopReason:'stop', timestamp:Date.now()};
      queueMicrotask(() => { stream.push({type:'start', partial:message}); stream.push({type:'done', reason:'stop', message}); stream.end(); });
      return stream;
    },
  });
  pi.registerCommand('test-reload', {description:'Reload for testing', handler:async (_args, ctx) => { await ctx.reload(); }});
  pi.on('agent_settled', (_event, ctx) => ctx.ui.notify(received ? 'MODEL_CONTEXT_OK' : 'MODEL_CONTEXT_BAD', 'info'));
}
`);
  fs.mkdirSync(path.join(f.root, '.local'));
  fs.writeFileSync(path.join(f.root, '.local/pi-adapter.json'), JSON.stringify({stateFile: f.state}));
  const env = { ...process.env, HOME: home, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1', PI_TELEMETRY: '0', TMPDIR: temp };
  for (const key of ['TOOLKIT_STATE', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GITLAB_TOKEN', 'GL_TOKEN']) delete env[key];
  const child = spawn('pi', ['--mode','rpc','--no-session','--offline','--provider','fixture','--model','offline','--no-extensions','--no-mcp','--no-prompt-templates','--no-themes','--no-context-files','-e',path.join(f.root,'src/extensions/skills.mjs'),'-e',capture], { cwd: f.root, env, stdio: ['pipe','pipe','pipe'] });
  let buffer = '', stderr = '', next = 0, onSettled;
  const pending = new Map(), events = [];
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.stdout.on('data', chunk => {
    buffer += chunk;
    let split;
    while ((split = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, split); buffer = buffer.slice(split + 1);
      if (!line) continue;
      const record = JSON.parse(line);
      if (record.type === 'response' && pending.has(record.id)) {
        const resolve = pending.get(record.id); pending.delete(record.id); resolve(record);
      } else {
        events.push(record);
        if (record.type === 'agent_settled') onSettled?.();
      }
    }
  });
  const request = value => new Promise((resolve, reject) => {
    const id = `test-${++next}`;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`RPC ${value.type} timed out: ${stderr}`)); }, 30000);
    pending.set(id, record => { clearTimeout(timer); resolve(record); });
    child.stdin.write(JSON.stringify({ ...value, id }) + '\n');
  });
  f.onCleanup(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.stdin.end();
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      try { await once(child, 'close'); } finally { clearTimeout(timer); }
    }
  });
  const listed = await request({ type: 'get_commands' });
  assert.equal(listed.success, true);
  const proxies = listed.data.commands.filter(command => command.name.startsWith('skill:toolkit-'));
  assert.equal(proxies.length, bundledSkills);
  for (const entry of ['create-task', 'create-bug', 'create-plan', 'analyze-issue', 'draft-reply']) {
    assert(proxies.some(command => command.name === `skill:toolkit-redmine-${entry}`));
  }
  assert(proxies.some(command => command.name === 'skill:toolkit-mr'));
  assert(proxies.some(command => command.name === 'skill:toolkit-mr-comments' && command.description.includes('Analyze Comments')));
  assert(proxies.every(command => command.source === 'skill'));
  let settleTimer;
  const settled = new Promise((resolve, reject) => {
    settleTimer = setTimeout(() => reject(new Error(`Pi did not settle: ${stderr}`)), 30000);
    onSettled = () => { clearTimeout(settleTimer); resolve(); };
  });
  f.onCleanup(() => clearTimeout(settleTimer));
  const invoked = await request({ type: 'prompt', message: '/skill:toolkit-mr-comments 处理当前分支 MR 评论，先只读收集并初步判断 capture-sentinel' });
  assert.equal(invoked.success, true, invoked.error);
  assert.equal(invoked.data.disposition, 'started');
  await settled;
  assert(events.some(event => event.method === 'notify' && event.message === 'MODEL_CONTEXT_OK'), JSON.stringify(events));
  f.cli('disable', 'plan-review');
  const blocked = await request({ type: 'prompt', message: '/skill:toolkit-plan-review capture-sentinel' });
  assert.equal(blocked.success, true);
  assert.equal(blocked.data.disposition, 'handled');
  assert(events.some(event => event.method === 'notify' && event.message.includes('UNAVAILABLE')));
  f.cli('disable', 'mr');
  const blockedChild = await request({ type: 'prompt', message: '/skill:toolkit-mr-comments capture-sentinel' });
  assert.equal(blockedChild.success, true);
  assert.equal(blockedChild.data.disposition, 'handled');
  const reset = await request({ type: 'prompt', message: '/test-reload' });
  assert.equal(reset.success, true);
  const refreshed = await request({ type: 'get_commands' });
  const remaining = refreshed.data.commands.filter(command => command.name.startsWith('skill:toolkit-'));
  assert.equal(remaining.length, proxies.length - 5);
  assert(!remaining.some(command => command.name.startsWith('skill:toolkit-mr')));
  assert(remaining.some(command => command.name === 'skill:toolkit-gitlab-query'));
  child.stdin.end();
  await once(child, 'close');
  assert.deepEqual(fs.readdirSync(temp).filter(name => name.startsWith('toolkit-pi-skills-')), []);
});
