import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { projectRoot } from '../cli/main.mjs';
import { loadTool } from '../core/registry.mjs';

const text = relative => fs.readFileSync(path.join(projectRoot, relative), 'utf8');
const entry = text('src/skills/engineering-toolkit/SKILL.md');

test('Pi exposes the entry and proxy extension, and the entry covers every bundled module', () => {
  const pkg = JSON.parse(text('package.json'));
  assert.equal(pkg.name, 'engineering-toolkit');
  assert.deepEqual(pkg.pi, { skills: ['./src/skills/engineering-toolkit'], extensions: ['./src/extensions/skills.mjs'] });
  assert(pkg.files.includes('src'));
  assert(pkg.files.includes('docs/migration/modules.md'));
  assert(!pkg.files.includes('skills/engineering-toolkit'));
  assert.deepEqual(fs.readdirSync(path.join(projectRoot, 'src', 'skills')), ['engineering-toolkit']);
  assert.match(entry, /^name: engineering-toolkit$/m);
  assert.doesNotMatch(entry, /fixture-project|example-corp/i);
  const groups = [...entry.matchAll(/^- \*\*.+? — (.+?)\*\*：/gm)];
  assert.equal(groups.length, 5);
  const routes = groups.flatMap(([, modules]) => [...modules.matchAll(/`([a-z0-9-]+)`/g)].map(match => match[1]));
  const ids = fs.readdirSync(path.join(projectRoot, 'src', 'tools')).sort();
  assert.deepEqual(routes.sort(), ids);
  for (const id of ids) {
    const { entries } = loadTool(path.join(projectRoot, 'src/tools', id)).definition;
    const parent = text(`src/tools/${id}/SKILL.md`);
    for (const [name, { resource }] of Object.entries(entries ?? {})) {
      assert(entry.includes(`\`${id} ${name}\``), `Missing direct route: ${id} ${name}`);
      assert(parent.includes(`toolkit resource ${id} ${resource}`), `Missing resource route: ${id} ${name}`);
    }
  }
  assert(entry.includes('不提供旧模块名称的兼容承诺'));
  assert(entry.includes('不虚构动作'));
  assert(entry.includes('manualOnly'));
  assert(entry.includes('已获得调用约定后'));
  assert(entry.includes('--state'));
});

test('source trees are under src and the root executable is only a launcher', () => {
  for (const name of ['extensions', 'tools', 'skills', 'tests', 'examples']) {
    assert(!fs.existsSync(path.join(projectRoot, name)), name);
    assert(fs.statSync(path.join(projectRoot, 'src', name)).isDirectory(), name);
  }
  assert.equal(text('toolkit'), "#!/usr/bin/env node\nimport './src/cli/index.mjs';\n");
});

test('npm test discovers root and nested test files', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-test-discovery-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  for (const name of ['root', 'core/nested', 'core/deeper/deep']) {
    const file = path.join(root, 'src/tests', `${name}.test.mjs`);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, `import test from 'node:test'; test(${JSON.stringify(name)}, () => {});\n`);
  }
  const command = JSON.parse(text('package.json')).scripts.test;
  const result = spawnSync('sh', ['-c', command], {
    cwd: root, encoding: 'utf8', timeout: 30000,
    env: {PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH}`, HOME: root, LANG: 'C.UTF-8'},
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /# tests 3\b/);
  for (const name of ['root', 'core/nested', 'core/deeper/deep']) assert(result.stdout.includes(name), name);
});

test('entry explains source trust recovery without bypassing approval or Pi state', () => {
  const usage = text('src/skills/engineering-toolkit/references/usage.md');
  assert(entry.includes('references/usage.md'));
  const guidance = `${entry}\n${usage}`;
  for (const text of [
    'toolkit 管理', '.local/pi-adapter.json', 'Pi 进程环境', '无法还原旧源码',
    'enable <id> --review', '用户明确批准目标状态、模块和已审核的当前摘要',
    'enable <id> --trust <已批准的当前摘要>', '不得自行将获取的摘要当作用户批准',
    '核对 `available`', '`/reload`', '不直接运行模块脚本',
  ]) assert(guidance.includes(text), text);
});

test('known local tasks do not need registry listing or repeated approval', () => {
  assert.match(entry, /用户明确要求本地修复或重构时，直接定位、编辑/);
  assert.match(entry, /只要求审查、理解或拟方案时不自动修改/);
  assert.match(entry, /`toolkit skill <id> <entry>`.*不必先读父模块/);
  assert.match(entry, /已知 ID 直接用 `toolkit skill <id>`/);
  assert.match(entry, /查未知能力或排查状态才用 `list`/);
  assert.match(entry, /只停止依赖该模块的步骤/);
});

// These are instruction-contract checks, not model behavior evaluations.
test('MR comment guidance removes pre-analysis approval without authorizing edits from analysis', () => {
  const body = text('src/tools/mr/references/comments.md');
  assert(!/未获得用户批准前，不深入分析|不追踪业务调用链|是否批准结合业务代码深入分析/.test(body));
  assert(!body.includes('已有同一快照的完整采集结果时直接复用'));
  assert(body.includes('代码 SHA 相同不能证明评论未变化'));
  assert.match(body, /再次要求查询当前或最新未解决评论[^\n]*重新调用 `mr-collect`/);
  for (const rule of [
    '分析评论已包含必要的代码阅读', '不修改代码、不发布回复',
    '不重复询问是否允许读代码或修复', '不能仅以“不是 bug”拒绝',
    '新建行内审阅评论仍走 MR 审阅的发布流程', '只停止依赖该模块的步骤',
  ]) assert(body.includes(rule), rule);
});

test('MR publication guidance reuses one precise approval while retaining technical checks', () => {
  assert(entry.includes('CLI 摘要用于防止请求变化，不是另一层人工审批'));
  const body = text('src/tools/mr/references/review/comment-publishing.md');
  assert(!/## 3\. 单独取得发布确认|用户确认请求后再执行/.test(body));
  for (const rule of [
    '一次“按上述内容发布”', '不另设人工审批', '仅批准正文、不要求发布时仍停在本地',
    '正文、类型、位置或快照变化后须重新批准', '已有发送记录一律拒绝再发',
    '不自动重试、删除、修改或重发评论',
  ]) assert(body.includes(rule), rule);
  const usage = text('src/tools/mr/references/review/script-usage.md');
  assert(usage.includes('不重复索要同一发布批准'));
  assert(usage.includes('不为必要的本地记录再索要批准'));
  const { actions } = loadTool(path.join(projectRoot, 'src/tools/mr')).definition;
  assert.equal(actions['record-approval'].effect, 'local-write');
  assert.equal(actions.publish.effect, 'remote-write');
});

test('test guidance separates isolated workload data from product catalogs and deployment authority', () => {
  const body = text('src/tools/api-test/SKILL.md');
  assert(!/禁止修改远端数据库记录|禁止替换远端动态库|只允许 SELECT 查询/.test(body));
  for (const rule of [
    '仅设计用例时不连接环境或执行测试', '不逐条重复询问',
    '创建业务测试库、填充样本', '不要直接修改产品目录、控制库或内部状态',
    '普通测试请求不自动包含这些操作', '清理只限已批准',
    '已有目标、范围和排除项在切换模块后继续适用',
    '只读打开并保留 WAL 上下文', '不执行 checkpoint',
  ]) assert(body.includes(rule), rule);
  const development = text('src/tools/development/SKILL.md');
  assert(development.includes('用户禁止编译时跳过'));
  assert(development.includes('目标不明、操作超出授权或需要改变既定契约时才补充确认'));
  assert(development.includes('部署授权不自动包括重启、停机或扩大目标'));
  const { description } = loadTool(path.join(projectRoot, 'src/tools/development')).definition;
  assert(description.includes('Reuse explicit authorization'));
  assert(!description.includes('each action requires its own authorization'));
});

test('comment guidance declares controlled comment actions while preserving approval and review boundaries', () => {
  const tool = loadTool(path.join(projectRoot, 'src/tools/gitlab'));
  assert.deepEqual(Object.keys(tool.definition.actions), ['mr-snapshot', 'mr-collect', 'mr-list', 'history-export', 'comment']);
  assert.equal(tool.definition.actions.comment.effect, 'remote-write');
  assert.deepEqual(Object.keys(tool.definition.actions.comment.variants), ['note', 'reply']);
  assert.deepEqual(tool.definition.requires, []);
  const body = text('src/tools/gitlab/references/comment.md');
  for (const boundary of [
    'toolkit resource gitlab references/query.md', 'toolkit skill mr review',
    'toolkit run gitlab comment', '完整 discussion ID', '可见范围', '完整精确正文',
    '重新展示并取得批准', 'quick actions', '不自动重试', '不提供服务端幂等键',
  ]) assert(body.includes(boundary), boundary);
  assert(!body.includes('toolkit run gitlab publish'));
  for (const file of ['src/tools/development/SKILL.md','src/tools/api-test/SKILL.md','src/tools/mr/references/comments.md']) {
    const caller = text(file);
    assert(caller.includes('toolkit skill gitlab comment'), file);
    assert(caller.includes('同意发布'), file);
  }
  for (const file of ['src/tools/development/SKILL.md','src/tools/api-test/SKILL.md']) {
    assert(text(file).includes('复用本轮已有的明确发布批准'), file);
  }
});

test('write guidance reuses precise approval while preserving changed-target checks', () => {
  const rebase = text('src/tools/git/references/rebase.md');
  assert.match(rebase, /已有明确批准覆盖这些内容时直接复用/);
  assert.match(rebase, /目标、基线或副作用超出批准范围时先确认/);
  assert.match(rebase, /fetch 更新了基线[\s\S]*重新核对并批准/);
  const comment = text('src/tools/gitlab/references/comment.md');
  assert.match(comment, /已有的明确发布批准，不重复询问/);
  assert.match(comment, /正文、目标、类型、讨论、可见范围或相关版本变化时重新展示并取得批准/);
  const redmine = text('src/tools/redmine/SKILL.md');
  assert.match(redmine, /已有明确批准覆盖精确请求时复用/);
  assert.match(redmine, /修改后须重新预览和批准/);
});

test('guidance asks only for the chosen task and missing inputs', () => {
  const description = text('src/tools/mr/references/description.md');
  assert.match(description, /已明确指定本地或远端基准时[\s\S]*直接按该基准继续/);
  assert.match(description, /未指定时停止内容生成和写入/);
  const timesheet = text('src/tools/personal-work/references/timesheet.md');
  assert.match(timesheet, /仅分析时直接交付，不询问登记批准/);
  assert.match(timesheet, /要求登记但尚未批准完整批次时再询问/);
  const summary = text('src/tools/personal-work/references/summary.md');
  assert.match(summary, /只核对所选来源需要的信息/);
  assert.match(summary, /不同来源的身份不自动等同/);
});

test('maintenance and commit guidance retain scoped safeguards without redundant gates', () => {
  const maintenance = text('src/tools/skill-maintenance/SKILL.md');
  assert.match(maintenance, /已有明确批准覆盖该创建请求时直接复用/);
  assert.match(maintenance, /高风险或复杂 Skill 已完成真实任务评估/);
  assert.match(maintenance, /不以用户完成审阅作为报告完成的前提/);
  const commit = text('src/tools/git/references/commit.md');
  assert.match(commit, /明确要求提交本任务全部改动且核实测试属于本任务时/);
  assert.match(commit, /无关或归属不明的测试即使已暂存也不纳入/);
  assert.match(commit, /仓库规范允许无编号时[\s\S]*不另问是否存在工单/);
  assert.match(commit, /仓库明确要求编号但无法确定时询问/);
});

test('internal code guidance retains explicit understanding scope and the migrated evaluation suites', () => {
  const tool = loadTool(path.join(projectRoot, 'src/tools/code'));
  assert.equal(tool.definition.manualOnly, false);
  assert.deepEqual(tool.definition.requires, []);
  const body = text('src/tools/code/references/understanding.md');
  for (const boundary of ['仅在用户明确要求', '默认只读', '默认跳过测试和 mock', '不深入三方库源码', 'Unknown']) {
    assert(body.includes(boundary), boundary);
  }
  assert(entry.includes('理解源码或生成理解文档仅在用户明确要求时使用'));
  for (const [sub, id, count] of [['cpp', 'cpp-coding', 11], ['review', 'code-review', 5]]) {
    assert(tool.definition.resources.includes(`references/${sub}/evals/evals.json`));
    const suite = JSON.parse(text(`src/tools/code/references/${sub}/evals/evals.json`));
    assert.equal(suite.skill_name, id);
    assert.equal(suite.evals.length, count);
  }
});

test('entry routing evaluation cases use existing module IDs', () => {
  const suite = JSON.parse(text('src/skills/engineering-toolkit/evals/evals.json'));
  assert.equal(suite.skill_name, 'engineering-toolkit');
  assert(suite.evals.length >= 3);
  assert.equal(new Set(suite.evals.map(item => item.id)).size, suite.evals.length);
  for (const item of suite.evals) {
    assert(item.prompt && item.expected_output);
    for (const id of item.modules) loadTool(path.join(projectRoot, 'src/tools', id));
    for (const [, id, name] of item.expected_output.matchAll(/`toolkit skill ([a-z0-9-]+) ([a-z0-9-]+)`/g)) {
      assert(item.modules.includes(id), `case ${item.id}: ${id}`);
      const { entries } = loadTool(path.join(projectRoot, 'src/tools', id)).definition;
      assert(Object.hasOwn(entries ?? {}, name), `case ${item.id}: ${id} ${name}`);
    }
  }
  assert.match(entry, /不得省略写前核实、快照复查、写后回读/);
  for (let id = 11; id <= 33; id++) {
    const item = suite.evals.find(item => item.id === id);
    assert(item?.expectations.length >= 2, `workflow evaluation ${id}`);
    assert(item.expectations.every(expectation => typeof expectation === 'string' && expectation.trim()));
  }
});

test('Redmine separates public reads from authenticated action dependencies', () => {
  const tool = loadTool(path.join(projectRoot, 'src/tools/redmine'));
  const { read, create, update, delete: remove } = tool.definition.actions;
  assert.deepEqual(read.environment, ['REDMINE_BASE_URL']);
  assert.deepEqual(read.variants['issue-fields'].environment, ['REDMINE_BASE_URL', 'REDMINE_API_KEY']);
  for (const name of ['issue', 'issue-replies', 'projects', 'time-report']) {
    assert.equal(Object.hasOwn(read.variants[name], 'environment'), false, `read.${name}`);
  }
  for (const [name, action] of Object.entries({ create, update, delete: remove })) {
    assert.deepEqual(action.environment, ['REDMINE_BASE_URL'], name);
    for (const [resource, variant] of Object.entries(action.variants)) {
      assert.deepEqual(variant.environment, ['REDMINE_BASE_URL', 'REDMINE_API_KEY'], `${name}.${resource}`);
    }
  }
  const guide = text('src/tools/redmine/SKILL.md');
  assert.match(guide, /写入、下载和 `issue-fields` 需要认证/);
  assert.match(guide, /缺失时在执行前停止/);
});
