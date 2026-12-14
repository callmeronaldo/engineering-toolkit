// Run from a trusted Git checkout, not from the installed package or the default test suite.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const source = path.resolve(import.meta.dirname, '../..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'toolkit-upgrade-'));
const env = { HOME: root, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' };
const git = (...args) => execFileSync('git', args, {
  cwd: source, env: { ...env, GIT_NO_LAZY_FETCH: '1' }, maxBuffer: 16 * 1024 * 1024,
});

function checkDelivery(paths) {
  const privateName = /^(?:\.local|\.git|\.env(?:\..*)?|\.npmrc|project-adapters|toolkit-state\.json|pi-adapter\.json|id_(?:rsa|ed25519)|settings\.local\.json|.*\.(?:key|pem|p12|pfx|kdbx|keyx))$/i;
  assert(!paths.some(file => file.split('/').some(part => privateName.test(part))),
    'Refusing local state, private adapters or credential files');
}

function install(dir, destination, files) {
  checkDelivery(files);
  fs.mkdirSync(destination);
  const archive = execFileSync('npm', ['pack', '--offline', '--ignore-scripts', '--silent', '--pack-destination', destination],
    { cwd: dir, env, encoding: 'utf8' }).trim();
  const tar = (...args) => execFileSync('tar', args, { cwd: destination, env, encoding: 'utf8' });
  const names = tar('-tzf', archive).trimEnd().split('\n');
  checkDelivery(names);
  const expected = files.map(name => `package/${name}`).sort();
  assert(names.length === expected.length && names.sort().every((name, i) => name === expected[i]),
    'Unexpected or missing package files');
  tar('-xzf', archive);
  const installed = path.join(destination, 'package');
  for (const file of files) {
    const target = path.join(installed, file);
    assert(fs.lstatSync(target).isFile(), file);
    assert(fs.readFileSync(target).equals(fs.readFileSync(path.join(dir, file))), file);
  }
  const sha = createHash('sha256').update(fs.readFileSync(path.join(destination, archive))).digest('hex');
  console.log(`${path.basename(destination)}: ${archive}, ${files.length} files, SHA256 ${sha}`);
  return path.join(installed, 'toolkit');
}

function client(bin, state) {
  return (args, error) => {
    const result = spawnSync(bin, ['--state', state, ...args, '--json'], { cwd: root, env, encoding: 'utf8' });
    if (result.error) throw result.error;
    const body = JSON.parse(result.stdout);
    assert.equal(result.status, error ? 2 : 0, `${args[0]}: ${body.error?.message ?? result.stderr}`);
    assert.equal(body.ok, !error);
    if (error) assert.equal(body.error.code, error);
    return body.data;
  };
}

try {
  for (const file of ['.local/state', 'project-adapters/sample', '.env.prod', 'test.key', 'secrets.kdbx', 'vault.keyx', 'settings.local.json', 'toolkit-state.json']) {
    assert.throws(() => checkDelivery([`package/src/${file}`]), /Refusing/);
  }
  // Exercise relocation and rollback without requiring a historical checkout.
  const paths = ['README.md', 'package.json', 'toolkit', 'src', 'docs'];
  const files = git('ls-files', '-z', '--', ...paths).toString().split('\0').filter(Boolean);
  const oldBin = install(source, path.join(root, 'old'), files);
  const newBin = install(source, path.join(root, 'new'), files);
  execFileSync(process.execPath, ['src/tests/task-paths.mjs'], { cwd: path.dirname(newBin), env, stdio: 'inherit' });
  const oldState = path.join(root, 'old.json'), newState = path.join(root, 'new.json');
  const old = client(oldBin, oldState), current = client(newBin, newState);
  const fresh = client(newBin, path.join(root, 'fresh.json'));
  assert.equal(fresh(['list']).initialized, false);
  fresh(['init', '--yes']);
  const bundled = fresh(['validate']).tools;
  assert.equal(bundled.length, 10);
  assert(bundled.every(tool => tool.available));
  assert(fresh(['doctor', 'git', 'status']).ready);
  fresh(['init', '--yes'], 'STATE');

  old(['init', '--yes']);
  old(['disable', 'plan-review']);
  old(['remove', 'api-test', '--yes']);
  const adapter = path.join(root, 'adapter');
  fs.mkdirSync(adapter);
  const skill = path.join(adapter, 'SKILL.md');
  const original = '# Original project rules\n';
  fs.writeFileSync(skill, original);
  fs.writeFileSync(path.join(adapter, 'tool.json'), JSON.stringify({ version: 1, id: 'fixture-project',
    description: 'offline fixture', skill: 'SKILL.md', resources: ['SKILL.md'], requires: ['git'], manualOnly: false, actions: {} }));
  const planned = fresh(['validate', '--plan', adapter]);
  assert.deepEqual(planned.tools.map(tool => tool.id), ['fixture-project']);
  fresh(['info', 'fixture-project'], 'NOT_FOUND');
  old(['add', adapter]);
  const digest = old(['info', 'fixture-project']).digest;
  old(['enable', 'fixture-project', '--trust', digest]);
  const action = ['run', 'git', 'rebase-abort'];
  const preview = old([...action, '--dry-run']).confirmation;
  assert.match(preview, /^[a-f0-9]{64}$/);
  const saved = fs.readFileSync(oldState);
  fs.copyFileSync(oldState, newState);
  assert(current(['list']).initialized);
  current(['migrate-names', '--yes']);
  current(['validate']);
  assert(fs.readFileSync(newState).equals(saved));
  assert.equal(current(['info', 'plan-review']).enabled, false);
  assert.equal(current(['info', 'api-test']).registered, false);
  assert(current(['info', 'redmine', 'activity-period']).available);
  assert.match(current(['skill', 'fixture-project']).content, /Original project rules/);
  assert.notEqual(current([...action, '--dry-run']).confirmation, preview);
  current([...action, '--confirm', preview], 'CONFIRMATION');
  current(['disable', 'git'], 'DEPENDENCY');
  current(['disable', 'fixture-project']);
  current(['disable', 'git']);
  current(['skill', 'git', 'commit'], 'UNAVAILABLE');
  current([...action, '--dry-run'], 'UNAVAILABLE');
  current(['enable', 'git']);
  current(['enable', 'fixture-project', '--trust', digest]);

  fs.writeFileSync(skill, '# Updated project rules\n');
  current(['skill', 'fixture-project'], 'UNAVAILABLE');
  current(['enable', 'fixture-project', '--trust', digest], 'TRUST');
  const updated = current(['info', 'fixture-project']).digest;
  current(['enable', 'fixture-project', '--trust', updated]);
  assert.match(current(['skill', 'fixture-project']).content, /Updated project rules/);
  old(['skill', 'fixture-project'], 'UNAVAILABLE');
  fs.writeFileSync(skill, original);
  old(['validate']);
  assert.match(old(['skill', 'fixture-project']).content, /Original project rules/);
  assert(old(['info', 'redmine']).actions.includes('activity-period'));
  assert(fs.readFileSync(oldState).equals(saved));
  current(['skill', 'fixture-project'], 'UNAVAILABLE');
  console.log('Fresh install, relocation, disable, review and paired rollback passed');

  const file = path.join(root, 'legacy.json');
  const legacy = client(newBin, file);
  const entry = { source: 'builtin', enabled: true, digest: 'a'.repeat(64) };
  const tools = { 'git-commit-message': entry };
  fs.writeFileSync(file, JSON.stringify({ version: 1, tools: { ...tools, 'codebase-knowledge': entry } }));
  const before = fs.readFileSync(file);
  legacy(['migrate-names', '--yes'], 'CONFLICT');
  assert(fs.readFileSync(file).equals(before));
  fs.writeFileSync(file, JSON.stringify({ version: 1, tools }));
  legacy(['migrate-names', '--yes']);
  const merged = legacy(['info', 'git']);
  assert(merged.registered && !merged.enabled);
  legacy(['skill', 'git', 'commit'], 'UNAVAILABLE');
  legacy(['validate']);
  console.log('Legacy migration and conflict preservation passed');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
