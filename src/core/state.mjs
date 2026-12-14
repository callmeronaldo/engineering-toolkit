import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { check, keys, readJson, object, ToolkitError } from './files.mjs';
import { builtinRenames, cppMergedIds, redmineMergedIds, groupedIds, externalizedIds, externalGuideNotice } from './names.mjs';

export function resolveState(root, cwd, explicit) {
  if (explicit !== undefined) return path.resolve(cwd, explicit);
  if (Object.hasOwn(process.env, 'TOOLKIT_STATE')) {
    check(process.env.TOOLKIT_STATE, 'STATE', 'TOOLKIT_STATE is empty');
    return path.resolve(cwd, process.env.TOOLKIT_STATE);
  }
  const file = path.join(root, '.local', 'pi-adapter.json');
  let stat;
  try { stat = fs.lstatSync(file); }
  catch (error) {
    if (error.code === 'ENOENT') return path.join(root, '.local', 'toolkit-state.json');
    throw error;
  }
  check(stat.isFile() && stat.size <= 65536, 'STATE', 'Invalid Pi adapter configuration');
  let config;
  try { config = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { throw new ToolkitError('STATE', 'Invalid Pi adapter configuration'); }
  check(object(config) && Object.keys(config).length === 1 && typeof config.stateFile === 'string'
    && path.isAbsolute(config.stateFile), 'STATE', 'Invalid Pi adapter configuration');
  return config.stateFile;
}

function validateState(state) {
  keys(state, ['version', 'tools'], 'state');
  check([1, 2].includes(state.version) && object(state.tools) && Object.keys(state.tools).length <= 512, 'STATE', 'Invalid state version/tools (maximum 512 registrations)');
  for (const [id, entry] of Object.entries(state.tools)) {
    check(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id), 'STATE', 'Invalid state tool ID');
    keys(entry, ['source', 'enabled', 'digest'], 'registration');
    check(typeof entry.source === 'string' && (entry.source === 'builtin' || path.isAbsolute(entry.source)), 'STATE', 'Invalid registered source');
    check(typeof entry.enabled === 'boolean' && /^[a-f0-9]{64}$/.test(entry.digest), 'STATE', 'Invalid registration state/digest');
  }
  return state;
}
export function readState(file) {
  if (!fs.existsSync(file)) {
    // A dangling symlink is not an absent configuration.
    try { fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return { version: 2, tools: {} }; throw error; }
    throw new ToolkitError('STATE', 'State must not be a symlink');
  }
  try {
    return validateState(readJson(file));
  } catch (error) {
    throw new ToolkitError('STATE', `Invalid state; preserve and repair ${file}: ${error.message}`);
  }
}
export function migrateBuiltinNames(state) {
  const tools = { ...state.tools };
  for (const id of externalizedIds) {
    if (tools[id]?.source === 'builtin') throw new ToolkitError('CONFLICT', externalGuideNotice(id));
  }
  const renamed = [];
  for (const [from, to] of Object.entries(builtinRenames)) {
    if (!Object.hasOwn(tools, from) || tools[from].source !== 'builtin') continue;
    check(!Object.hasOwn(tools, to), 'CONFLICT', `Both ${from} and ${to} are registered; resolve the conflict before migration`);
    // A renamed module must not become available without an explicit enable.
    tools[to] = { ...tools[from], enabled: false };
    delete tools[from];
    renamed.push({ from, to });
  }
  const merged = [];
  const from = cppMergedIds.filter(id => Object.hasOwn(tools, id) && tools[id].source === 'builtin');
  if (from.length) {
    check(!Object.hasOwn(tools, 'cpp-coding'), 'CONFLICT', 'cpp-coding and its old components are both registered; resolve the conflict before migration');
    check(!(from.includes('clang-tidy') && from.includes('cpp-check')), 'CONFLICT', 'Both clang-tidy and cpp-check are registered; resolve the conflict before migration');
    // A union of capabilities must not inherit enablement or source trust from a subset.
    const digest = crypto.createHash('sha256').update(JSON.stringify({ mergedFrom: from.map(id => [id, tools[id]]) })).digest('hex');
    tools['cpp-coding'] = { source: 'builtin', enabled: false, digest };
    for (const id of from) delete tools[id];
    merged.push({ from, to: 'cpp-coding' });
  }
  const redmineFrom = redmineMergedIds.filter(id => Object.hasOwn(tools, id) && tools[id].source === 'builtin');
  if (redmineFrom.length) {
    check(!Object.hasOwn(tools, 'redmine') || tools.redmine.source === 'builtin', 'CONFLICT', 'External redmine registration conflicts with the merged built-in');
    const digest = crypto.createHash('sha256').update(JSON.stringify({ previous: tools.redmine, mergedFrom: redmineFrom.map(id => [id, tools[id]]) })).digest('hex');
    tools.redmine = { source: 'builtin', enabled: false, digest };
    for (const id of redmineFrom) delete tools[id];
    merged.push({ from: redmineFrom, to: 'redmine' });
  }
  for (const [to, ids] of Object.entries(groupedIds)) {
    const from = ids.filter(id => Object.hasOwn(tools, id) && tools[id].source === 'builtin');
    if (!from.length) continue;
    check(!Object.hasOwn(tools, to) || tools[to].source === 'builtin', 'CONFLICT', `External ${to} registration conflicts with the merged built-in`);
    const digest = crypto.createHash('sha256').update(JSON.stringify({ previous: tools[to], mergedFrom: from.map(id => [id, tools[id]]) })).digest('hex');
    tools[to] = { source: 'builtin', enabled: false, digest };
    for (const id of from) delete tools[id];
    merged.push({ from, to });
  }
  // Development gained log-query even when the old state did not register it.
  if (state.version === 1 && tools.development?.source === 'builtin' && tools.development.enabled) {
    tools.development = { ...tools.development, enabled: false };
    merged.push({ from: ['development'], to: 'development' });
  }
  return { state: validateState({ ...state, version: 2, tools }), renamed, merged };
}
export function saveState(file, state) {
  validateState(state);
  const text = JSON.stringify(state, null, 2) + '\n';
  check(Buffer.byteLength(text) <= 1024 * 1024, 'STATE', 'State exceeds the 1 MiB read limit; previous state is unchanged');
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  let descriptor;
  let replaced = false;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, text);
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.renameSync(temporary, file);
    replaced = true;
    const directory = fs.openSync(path.dirname(file), 'r');
    try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
  } catch (error) {
    if (replaced) throw new ToolkitError('STATE_WRITE', 'State was replaced but durability verification failed; inspect it before retrying', { state: file, outcome: 'unknown', cause: error.code });
    throw error;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}
export async function withLock(file, operation, canWait) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const lock = `${file}.lock`;
  let deadline;
  for (;;) {
    try { fs.mkdirSync(lock, { mode: 0o700 }); break; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // Wait briefly before execution only; never reclaim a lock or replay an action.
      deadline ??= performance.now() + (canWait?.() ? 5000 : 0);
      const remaining = deadline - performance.now();
      if (remaining <= 0) throw new ToolkitError('BUSY', `State/action lock is occupied: ${lock}; wait for the active action or inspect owner.json before manual crash recovery`);
      await delay(Math.min(50, remaining));
    }
  }
  try {
    fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), { mode: 0o600 });
    return await operation();
  } finally {
    // shortcut: SIGKILL/crashes leave a lock for inspection; never guess that a PID is safe to reclaim.
    fs.rmSync(lock, { recursive: true });
  }
}
