import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { isUtf8 } from 'node:buffer';
import { check, keys, inside, hash, canonical, executable, ToolkitError } from './files.mjs';
import { actionContract, actionDependencies } from './registry.mjs';

function piActivityScope(input) {
  if (Object.hasOwn(input, 'root')) return input;
  const file = process.env.PI_SESSION_FILE;
  check(file && path.isAbsolute(file) && path.extname(file) === '.jsonl', 'SESSION_SCOPE',
    'No persisted Pi session location; provide an explicit root and layout');
  const parent = path.dirname(file);
  check(fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() &&
    fs.lstatSync(parent, { throwIfNoEntry: false })?.isDirectory(), 'SESSION_SCOPE',
    'Pi session file or directory is missing or linked; provide an explicit root and layout');
  const sessions = path.resolve(process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), '.pi', 'agent'), 'sessions');
  const grouped = path.dirname(parent) === sessions && /^--.+--$/.test(path.basename(parent)) &&
    fs.lstatSync(sessions, { throwIfNoEntry: false })?.isDirectory();
  const layout = grouped ? 'grouped' : 'flat';
  check(!Object.hasOwn(input, 'layout') || input.layout === layout, 'SESSION_SCOPE',
    'Layout does not match Pi session location; provide an explicit root for a different layout');
  return { ...input, root: fs.realpathSync(grouped ? sessions : parent), layout };
}

export function prepare(tool, name, input, cwd, timeout, dependencies = {}) {
  check(!name.includes('.'), 'ACTION', 'Use the action name and select resource in the input JSON');
  let action = actionContract(tool.definition, name);
  let resource;
  if (action.variants) {
    check(Object.hasOwn(input, 'resource') && typeof input.resource === 'string', 'INPUT', 'Expected resource in input');
    ({ resource, ...input } = input);
    action = actionContract(tool.definition, name, resource);
  }
  keys(input, Object.keys(action.parameters), 'input');
  if (tool.source === 'builtin' && tool.definition.id === 'personal-work' && name === 'pi-activity') input = piActivityScope(input);
  cwd = fs.realpathSync(cwd);
  check(fs.statSync(cwd).isDirectory(), 'INPUT', 'cwd must be a directory');
  const flags = [];
  const positional = [];
  const files = {};
  for (const [key, parameter] of Object.entries(action.parameters)) {
    const value = Object.hasOwn(input, key) ? input[key] : undefined;
    if (value === undefined) {
      check(!parameter.required, 'INPUT', `Missing input: ${key}`);
      continue;
    }
    check(typeof value === (parameter.type === 'integer' ? 'number' : parameter.type), 'INPUT', `${key}: expected ${parameter.type}`);
    if (parameter.type === 'integer') check(Number.isSafeInteger(value), 'INPUT', `${key}: expected safe integer`);
    if (typeof value === 'number') check(Number.isFinite(value), 'INPUT', `${key}: expected finite number`);
    if (typeof value === 'string') check(value.length > 0 && value.length <= 65536 && !value.includes('\0') && !value.startsWith('-'), 'INPUT', `${key}: empty, oversized, NUL or option-like value`);
    if (parameter.format === 'https-url') {
      let url;
      try { url = new URL(value); } catch { throw new ToolkitError('INPUT', `${key}: expected a canonical HTTPS URL`); }
      check(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash, 'INPUT', `${key}: expected HTTPS without credentials, query or fragment; use configured authentication`);
    }
    if (parameter.enum) check(parameter.enum.includes(value), 'INPUT', `${key}: value is not allowed`);
    if (parameter.min !== undefined) check(value >= parameter.min, 'INPUT', `${key}: below minimum`);
    if (parameter.max !== undefined) check(value <= parameter.max, 'INPUT', `${key}: above maximum`);
    if (parameter.file) {
      const file = fs.realpathSync(path.resolve(cwd, value));
      check(fs.statSync(file).isFile() && fs.statSync(file).size <= 16 * 1024 * 1024, 'INPUT', `${key}: expected input file <= 16 MiB`);
      files[key] = { path: file, sha256: hash(fs.readFileSync(file)) };
    }
    if (parameter.position !== undefined) positional[parameter.position] = String(value);
    else if (parameter.type === 'boolean') { if (value) flags.push(parameter.flag); }
    else flags.push(parameter.flag, String(value));
  }
  for (let index = 0; index < positional.length; ++index) check(positional[index] !== undefined, 'INPUT', 'Cannot skip an earlier positional argument');
  const program = executable(action.program);
  const args = [...(action.script ? [inside(tool.root, action.script)] : []), ...action.args, ...positional, ...flags];
  const timeoutMs = timeout ?? action.timeoutMs;
  check(Number.isInteger(timeoutMs) && timeoutMs >= 10 && timeoutMs <= 86400000, 'INPUT', 'timeout must be 10..86400000 ms');
  const targets = {};
  for (const key of action.environment.filter(key => key.endsWith('_BASE_URL'))) {
    if (!process.env[key]) continue;
    let url;
    try { url = new URL(process.env[key]); } catch { throw new ToolkitError('INPUT', `Invalid target URL: ${key}`); }
    check(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash,
      'INPUT', `${key} must be an HTTP(S) base URL without credentials, query or fragment`);
    targets[key] = url.href;
  }
  const plan = { module: tool.definition.id, action: name, ...(resource && { resource }), toolDigest: tool.digest, dependencies, program: program ?? action.program,
    args, cwd, effect: action.effect, timeoutMs, files, targets,
    // Bind target selection as well as argv, without exposing credential values in the preview.
    environmentDigest: hash(JSON.stringify(canonical(process.env))) };
  return { ...plan, confirmation: hash(JSON.stringify(canonical(plan))),
    missing: actionDependencies(action), requiresConfirmation: action.effect !== 'read', output: action.output, exitCodes: action.exitCodes };
}

export async function execute(plan, confirmation) {
  check(plan.missing.length === 0, 'DEPENDENCY', 'Missing action dependencies', plan.missing);
  if (plan.requiresConfirmation) check(confirmation === plan.confirmation, 'CONFIRMATION', 'Missing or stale confirmation; re-run --dry-run and review the request and process environment; a digest is not approval', { confirmation: plan.confirmation });
  check(process.platform === 'linux', 'PLATFORM', 'Action execution currently supports Linux process-group cancellation only');
  const limit = 4 * 1024 * 1024;
  return await new Promise((resolve, reject) => {
    const child = spawn(plan.program, plan.args, { cwd: plan.cwd, env: process.env, shell: false, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = [];
    let stderr = [];
    let bytes = 0;
    let stopped;
    let escalation;
    function signalGroup(signal) {
      if (!child.pid) return;
      try { process.kill(-child.pid, signal); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
    function stop(reason) {
      if (stopped) return;
      stopped = reason;
      signalGroup('SIGTERM');
      escalation = setTimeout(() => signalGroup('SIGKILL'), 1000);
    }
    function collect(destination, chunk) {
      bytes += chunk.length;
      if (bytes <= limit) destination.push(chunk);
      else stop('OUTPUT_LIMIT');
    }
    child.stdout.on('data', chunk => collect(stdout, chunk));
    child.stderr.on('data', chunk => collect(stderr, chunk));
    const timer = setTimeout(() => stop('TIMEOUT'), plan.timeoutMs);
    const interrupt = () => stop('CANCELLED');
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    function cleanup() {
      clearTimeout(timer);
      clearTimeout(escalation);
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    }
    child.on('error', error => {
      cleanup();
      reject(new ToolkitError('SPAWN', `Cannot launch ${plan.module}.${plan.action}: ${error.code ?? 'spawn failed'}`));
    });
    child.on('close', (code, signal) => {
      // A tool must not leave detached descendants running after its reported completion.
      signalGroup('SIGKILL');
      cleanup();
      const output = Buffer.concat(stdout);
      stdout = output.toString('utf8');
      stderr = Buffer.concat(stderr).toString('utf8');
      let data;
      if (plan.output === 'json') {
        try {
          check(isUtf8(output), 'INVALID_OUTPUT', 'JSON output must be UTF-8');
          data = JSON.parse(stdout);
        } catch {
          if (!stopped && Object.hasOwn(plan.exitCodes, String(code))) stopped = 'INVALID_OUTPUT';
        }
      }
      const ok = !stopped && Object.hasOwn(plan.exitCodes, String(code));
      resolve({ ok, module: plan.module, action: plan.action, ...(plan.resource && { resource: plan.resource }), exitCode: code, signal,
        status: ok ? plan.exitCodes[String(code)] : stopped ?? 'ACTION_FAILED',
        outcome: !ok && plan.effect !== 'read' ? 'unknown' : 'reported',
        ...(data !== undefined ? { data } : { stdout }), stderr,
        complete: ok, truncated: stopped === 'OUTPUT_LIMIT' });
    });
  });
}
