import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isUtf8 } from 'node:buffer';
import { createInterface } from 'node:readline';
import { check, readJson, inside, object, ToolkitError, hash } from '../core/files.mjs';
import { loadTool, registry, findTool, summary, actionContract, actionDependencies, requiredSources } from '../core/registry.mjs';
import { resolveState, readState, saveState, withLock, migrateBuiltinNames } from '../core/state.mjs';
import { prepare, execute } from '../core/run.mjs';

export const projectRoot = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
const builtinRoot = path.join(projectRoot, 'src', 'tools');
const help = `Engineering toolkit (project-local; does not install or configure Pi)
Usage: toolkit COMMAND [arguments] [--state FILE] [--json] [--pretty]
  init --yes                         Register the bundled tools in a new local state
  migrate-names --yes                 Migrate old IDs; renamed/merged tools stay disabled
  list [--skills] [--json]           List tools, availability and diagnostics
  info ID [ACTION ...] [--json]      Show tool index or selected action contracts
  info ID --full [--json]            Show the full tool definition
  skill ID [ENTRY]                   Return module or entry instructions (not execute them)
  resources ID                       List declared resources
  resource ID RELATIVE_PATH           Read one declared resource
  doctor [ID [ACTION ...]]           Check local readiness without running actions
  validate [DIRECTORY]                Validate registry, or inspect a new tool
  validate --plan DIRECTORY ...       Preview new external tools in dependency order
  add DIRECTORY | builtin:ID          Register without executing code; initially disabled
  enable ID [--trust SHA256 | --review]
                                     Enable a built-in, or review and trust an external tool
  disable ID                         Disable future skill/resource/action access
  remove ID --yes                     Unregister only; never delete source or results
  run ID ACTION [--input FILE|-] [--cwd DIR] [--timeout MS]
                [--dry-run] [--confirm SHA256]

list/info/skill/resource return text unless --json. Other commands return JSON.
JSON output is compact by default; add --pretty for indented output.
Default state: TOOLKIT_STATE, .local/pi-adapter.json, or .local/toolkit-state.json.
Actions are argv-based, never shell strings. Non-read actions require an exact preview digest.
Confirmation is a caller contract, not user authentication or a sandbox.
`;
const booleanOptions = new Set(['json', 'pretty', 'full', 'yes', 'dry-run', 'skills', 'review', 'plan']);
const common = ['state', 'json', 'pretty'];
const allowed = {
  help: [], init: ['yes'], 'migrate-names': ['yes'], list: ['skills'], info: ['full'], skill: [], resources: [], resource: [],
  doctor: [], validate: ['plan'], add: [], enable: ['trust', 'review'], disable: [], remove: ['yes'],
  run: ['input', 'cwd', 'timeout', 'dry-run', 'confirm'],
};
function parse(argv) {
  const options = Object.create(null);
  const positional = [];
  for (let index = 0; index < argv.length; ++index) {
    const token = argv[index];
    if (token === '--help' || token === '-h') return { command: 'help', args: [], options: {} };
    if (!token.startsWith('--')) { positional.push(token); continue; }
    const separator = token.indexOf('=');
    const key = token.slice(2, separator < 0 ? undefined : separator);
    check(!Object.hasOwn(options, key), 'USAGE', `Repeated option: --${key}`);
    if (booleanOptions.has(key)) {
      check(separator < 0, 'USAGE', `--${key} takes no value`);
      options[key] = true;
    } else {
      const value = separator < 0 ? argv[++index] : token.slice(separator + 1);
      check(value !== undefined && value.length > 0 && !value.startsWith('--'), 'USAGE', `--${key} needs a value`);
      options[key] = value;
    }
  }
  const command = positional.shift() ?? 'help';
  check(Object.hasOwn(allowed, command), 'USAGE', `Unknown command: ${command}`);
  for (const key of Object.keys(options)) check([...common, ...allowed[command]].includes(key), 'USAGE', `Unsupported option for ${command}: --${key}`);
  return { command, args: positional, options };
}
function json(data, pretty) { process.stdout.write(JSON.stringify({ ok: true, data }, null, pretty ? 2 : undefined) + '\n'); }
function printable(value) {
  return String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, char => JSON.stringify(char).slice(1, -1));
}
function detailLines(name, value, indent = '') {
  const label = `${indent}${printable(name)}:`;
  if (value === null) return [`${label} (none)`];
  if (Array.isArray(value)) {
    if (!value.length) return [`${label} (none)`];
    if (value.every(item => !object(item))) return [`${label} ${value.map(printable).join(', ')}`];
    return [label, ...value.map(item => `${indent}  - ${printable(item)}`)];
  }
  if (object(value)) {
    const entries = Object.entries(value);
    return entries.length ? [label, ...entries.flatMap(([key, item]) => detailLines(key, item, `${indent}  `))] : [`${label} (none)`];
  }
  return [`${label} ${value === '' ? '""' : printable(value)}`];
}
function listText(data) {
  const width = Math.max(4, ...data.tools.map(tool => tool.id.length));
  const lines = [`State: ${printable(data.state)}`, `Initialized: ${data.initialized ? 'yes' : 'no'}`, '',
    `${'Tool'.padEnd(width)}  ${'Status'.padEnd(14)}  Name`];
  for (const tool of data.tools) {
    const status = tool.available ? 'Available' : !tool.registered ? 'Not registered' : !tool.enabled ? 'Disabled'
      : tool.reason?.startsWith('Source changed;') ? 'Source changed' : 'Unavailable';
    lines.push(`${tool.id.padEnd(width)}  ${status.padEnd(14)}  ${printable(tool.title)}`);
    if (status === 'Unavailable' && tool.reason) lines.push(`  Reason: ${printable(tool.reason)}`);
  }
  if (data.diagnostics.length) {
    lines.push('', 'Registry issues:');
    for (const issue of data.diagnostics) lines.push(`  ${printable(issue.id)}: ${printable(issue.code)} - ${printable(issue.message)}`);
  }
  return lines.join('\n') + '\n';
}
function dependenciesOf(action) {
  if (!action.variants) return actionDependencies(action);
  const contracts = Object.values(action.variants).map(variant => ({ ...action, ...variant }));
  return [...new Set(contracts.flatMap(actionDependencies))];
}
function fullInfo(view, tool, selection = []) {
  const details = summary(view, tool);
  let definition = tool.definition;
  if (selection.length) {
    details.actions = [...new Set(selection)];
    const actions = Object.fromEntries(details.actions.map(name => [name, actionContract(definition, name)]));
    definition = { version: definition.version, actions };
  }
  const dependencies = Object.fromEntries(details.actions.map(name => [name, dependenciesOf(definition.actions[name])]));
  return { ...details, definition, dependencies };
}
function actionInfo(view, tool, selection) {
  const details = summary(view, tool);
  const actions = [...new Set(selection)];
  const definition = { version: tool.definition.version,
    actions: Object.fromEntries(actions.map(name => [name, actionContract(tool.definition, name)])) };
  const dependencies = Object.fromEntries(actions.map(name => [name, dependenciesOf(definition.actions[name])]));
  return { id: details.id, title: details.title, available: details.available, reason: details.reason,
    digest: details.digest, actions, definition, dependencies };
}
function indexInfo(view, tool) {
  const details = summary(view, tool);
  const { definition } = tool;
  const actions = Object.fromEntries(Object.entries(definition.actions).map(([name, action]) => [name, {
    description: action.description, effect: action.effect, output: action.output,
    ...(action.variants ? { variants: Object.keys(action.variants) } : {}) }]));
  const index = { version: definition.version, actions,
    ...(definition.entries ? { entries: Object.fromEntries(Object.entries(definition.entries).map(([name, entry]) => [name, entry.title])) } : {}) };
  const dependencies = Object.fromEntries(details.actions.map(name => [name, dependenciesOf(definition.actions[name])]));
  return { ...details, definition: index, dependencies };
}
function infoText(data, full = false) {
  const { definition } = data;
  const actionText = action => {
    if (Array.isArray(action.variants)) return action;
    if (action.variants) return { description: action.description, effect: action.effect, output: action.output, variants: Object.keys(action.variants) };
    return action;
  };
  const fields = {
    Tool: data.id, Name: data.title, Status: data.available ? 'Available' : `Unavailable: ${data.reason}`,
    ...(data.registered !== undefined && { Registered: data.registered, Enabled: data.enabled }),
    ...(data.description !== undefined && { Description: data.description }),
    ...(data.source !== undefined && { Source: data.source }),
    ...(full && { Directory: data.root }), 'SHA-256': data.digest,
    ...(data.manualOnly !== undefined && { 'Manual only': data.manualOnly }),
    ...(data.requires !== undefined && { Requires: data.requires }),
    ...(data.skill !== undefined && { Skill: data.skill }),
    ...(definition.entries && { Entries: definition.entries }),
    ...(definition.resources && { Resources: definition.resources }),
    Actions: Object.fromEntries(Object.entries(definition.actions).map(([name, action]) => [name, actionText(action)])),
    'Missing dependencies': data.dependencies, 'Format version': definition.version,
  };
  return Object.entries(fields).flatMap(([name, value]) => detailLines(name, value)).join('\n') + '\n';
}
function count(args, minimum, maximum = minimum) { check(args.length >= minimum && args.length <= maximum, 'USAGE', 'Wrong number of arguments; see toolkit help'); }
function healthy(view, previous = { diagnostics: [] }) {
  const issues = view.diagnostics.filter(item => !previous.diagnostics.some(old => old.id === item.id && old.code === item.code && old.message === item.message));
  check(issues.length === 0, 'REGISTRY', 'Registry validation failed', issues);
}
function inputValue(file) {
  if (!file) return {};
  if (file !== '-') {
    const input = path.resolve(file);
    check(!/^\/(?:dev\/stdin|(?:dev|proc\/self)\/fd\/\d+)$/.test(input), 'INVALID',
      `Not a regular file: ${input}; use --input - and pipe or redirect JSON to stdin`);
    return readJson(input);
  }
  const chunks = [];
  let length = 0;
  for (;;) {
    const buffer = Buffer.alloc(65536);
    const size = fs.readSync(0, buffer, 0, buffer.length, null);
    if (!size) break;
    length += size;
    check(length <= 1024 * 1024, 'INPUT', 'stdin JSON exceeds 1 MiB');
    chunks.push(buffer.subarray(0, size));
  }
  const data = Buffer.concat(chunks);
  check(isUtf8(data), 'INPUT', 'stdin JSON must be UTF-8');
  try { return JSON.parse(data.toString('utf8')); }
  catch { throw new ToolkitError('INPUT', 'stdin must contain one JSON value'); }
}
function stripFrontmatter(text) {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n+/, '');
}
function skillContent(tool, stateFile, entry) {
  check(tool.definition.skill, 'RESOURCE', 'This tool has no Skill; use info for its actions');
  const skill = inside(tool.root, tool.definition.skill);
  const base = path.dirname(skill);
  const toolkitPath = path.join(projectRoot, 'toolkit');
  let body = stripFrontmatter(fs.readFileSync(skill, 'utf8'));
  if (entry !== undefined) {
    check(Object.hasOwn(tool.definition.entries ?? {}, entry), 'RESOURCE', `Unknown entry: ${entry}`);
    const resource = tool.definition.entries[entry].resource;
    const file = inside(tool.root, resource);
    body += `\n\n# 指定子入口：${entry}\n\n已附 ${resource}，无需重读。遵守父模块约束，只处理所选任务。子入口资料基准目录：${path.dirname(file)}\n\n${fs.readFileSync(file, 'utf8')}`;
  }
  return { id: tool.definition.id, ...(entry === undefined ? {} : { entry }), title: tool.definition.title ?? tool.definition.id, digest: tool.digest, manualOnly: tool.definition.manualOnly,
    baseDir: base, toolkitPath, stateFile, resources: tool.definition.resources,
    content: `# Toolkit 调用约定\n\n工具：${tool.definition.title ?? tool.definition.id}（${tool.definition.id}）\n\n获取指引本身不代表执行、写入或访问个人数据的授权。${tool.definition.manualOnly ? '此模块仅供用户明确指定的任务，不自动选择。' : ''}\n` +
      `套件可执行文件：${JSON.stringify(toolkitPath)}\n本次状态文件：${JSON.stringify(stateFile)}\n资料基准目录：${base}\n` +
      `用上述绝对路径和 --state 指定同一状态，按 shell 规则引用。忽略旧安装示例，不查改全局 Pi 配置。\n` +
      `跨模块用 toolkit skill ID [ENTRY]（精确 ID）；用 toolkit info ID [ACTION ...] 一次核对所需契约。toolkit run 重新校验状态，只执行声明动作；其他步骤由 Agent 按授权处理。\n\n${body}` };
}

export async function main(argv = process.argv.slice(2)) {
  const { command, args, options } = parse(argv);
  if (command === 'help') { process.stdout.write(help); return 0; }
  const stateFile = resolveState(projectRoot, process.cwd(), options.state);
  const viewNow = () => registry(builtinRoot, readState(stateFile));
  let review;
  if (command === 'enable' && options.review) {
    count(args, 1);
    check(!options.trust, 'USAGE', '--review and --trust cannot be combined');
    check(process.stdin.isTTY && process.stderr.isTTY, 'CONFIRMATION', '--review requires a terminal; use --trust <reviewed digest> for non-interactive use');
    const state = readState(stateFile);
    const view = registry(builtinRoot, state);
    check(Object.hasOwn(state.tools, args[0]), 'NOT_FOUND', 'Tool is not registered');
    const entry = state.tools[args[0]];
    check(view.tools.has(args[0]), 'INVALID', 'Cannot enable a missing/invalid tool');
    const tool = findTool(view, args[0]);
    const data = fullInfo(view, tool);
    process.stderr.write(`State: ${printable(stateFile)}\nRegistered SHA-256: ${entry.digest}\n${infoText(data, true)}\nReview the source in Directory above. Type yes to trust and enable this exact version: `);
    const input = createInterface({ input: process.stdin, terminal: false });
    let answer;
    try {
      answer = await new Promise(resolve => {
        input.once('line', resolve);
        input.once('close', () => resolve(''));
      });
    } finally { input.close(); }
    check(answer.trim() === 'yes', 'CONFIRMATION', 'Trust not confirmed; state unchanged');
    review = { entry: { ...entry }, digest: tool.digest, root: tool.root, source: tool.source };
  }
  if (['init', 'add', 'enable', 'disable', 'remove', 'migrate-names'].includes(command)) {
    return await withLock(stateFile, async () => {
      let state = readState(stateFile);
      let view = registry(builtinRoot, state);
      const previous = view;
      let renamed;
      let merged;
      const previousVersion = state.version;
      if (command === 'migrate-names') {
        count(args, 0);
        check(options.yes, 'CONFIRMATION', 'migrate-names --yes migrates old IDs into disabled tools; it never enables them');
        check(fs.existsSync(stateFile), 'STATE', 'No state to migrate; use init for a new installation');
        ({ state, renamed, merged } = migrateBuiltinNames(state));
      } else if (command === 'init') {
        count(args, 0);
        check(options.yes, 'CONFIRMATION', 'init --yes explicitly selects the current bundled tools');
        check(!fs.existsSync(stateFile), 'STATE', 'State already exists; init never overwrites it');
        healthy(view);
        for (const [id, tool] of view.tools) state.tools[id] = { source: 'builtin', enabled: true, digest: tool.digest };
      } else if (command === 'add') {
        count(args, 1);
        let tool;
        let source;
        if (args[0].startsWith('builtin:')) {
          tool = view.tools.get(args[0].slice(8));
          check(tool?.source === 'builtin', 'NOT_FOUND', 'Unknown built-in tool');
          source = 'builtin';
        } else {
          tool = loadTool(path.resolve(args[0]));
          source = tool.root;
          check(!view.tools.has(tool.definition.id), 'CONFLICT', 'Tool ID is already supplied by the registry');
        }
        check(!Object.hasOwn(state.tools, tool.definition.id), 'CONFLICT', 'Tool is already registered');
        const issues = view.diagnostics.filter(item => item.id === tool.definition.id);
        check(!issues.length, 'REGISTRY', 'Tool ID has registry issues', issues);
        state.tools[tool.definition.id] = { source, enabled: false, digest: tool.digest };
      } else {
        count(args, 1);
        // Broken or conflicting external tools must still be removable by their registered ID.
        const id = args[0];
        check(id && Object.hasOwn(state.tools, id), 'NOT_FOUND', 'Tool is not registered');
        if (command === 'enable') {
          check(view.tools.has(id), 'INVALID', 'Cannot enable a missing/invalid tool');
          const tool = findTool(view, id);
          const entry = state.tools[id];
          if (review) check(entry.source === review.entry.source && entry.enabled === review.entry.enabled
            && entry.digest === review.entry.digest && tool.source === review.source && tool.root === review.root
            && tool.digest === review.digest, 'TRUST', 'Tool or registration changed during review; review again');
          if (entry.source !== 'builtin' || options.trust) check((review?.digest ?? options.trust) === tool.digest, 'TRUST', 'Inspect the source and enable with --trust <current digest>', { digest: tool.digest });
          entry.digest = tool.digest;
          entry.enabled = true;
        } else {
          const dependents = [...view.tools.values()].filter(tool => tool.registration?.enabled && tool.definition.requires.includes(id)).map(tool => tool.definition.id);
          check(!dependents.length, 'DEPENDENCY', 'Disable dependents first', dependents);
          if (command === 'remove') {
            check(options.yes, 'CONFIRMATION', 'remove --yes unregisters the tool without deleting its files');
            delete state.tools[id];
          } else state.tools[id].enabled = false;
        }
      }
      view = registry(builtinRoot, state);
      if (command === 'enable') {
        const problem = view.reason(args[0]);
        check(!problem, 'DEPENDENCY', problem);
      }
      if (['add', 'enable'].includes(command)) healthy(view, previous);
      else if (!['disable', 'remove'].includes(command)) healthy(view);
      if (command !== 'migrate-names' || renamed.length || merged.length || state.version !== previousVersion) saveState(stateFile, state);
      json({ operation: command, state: stateFile, ...(renamed ? { renamed, merged } : {}), tools: [...view.tools.values()].map(tool => summary(view, tool)), diagnostics: view.diagnostics }, options.pretty);
      return 0;
    });
  }
  if (command === 'run') {
    count(args, 2);
    const input = inputValue(options.input);
    check(object(input), 'INPUT', 'Action input must be a JSON object');
    return await withLock(stateFile, async () => {
      const view = viewNow();
      const tool = findTool(view, args[0], true);
      const cwd = path.resolve(options.cwd ?? process.cwd());
      let selected = tool, request = input, ids = [];
      let configDigest;
      if (tool.source === 'builtin' && tool.definition.id === 'archive' && args[1] === 'collect') {
        check(typeof input.config === 'string' && typeof input.output === 'string', 'INPUT', 'Expected archive config and output paths');
        const config = fs.realpathSync(path.resolve(cwd, input.config));
        const bytes = fs.readFileSync(config);
        check(bytes.length <= 16 * 1024 * 1024 && isUtf8(bytes), 'INPUT', 'Expected UTF-8 config <= 16 MiB');
        configDigest = hash(bytes);
        const { plan: collection } = await import('../tools/archive/sources.mjs');
        const commands = new Set(), environment = new Set();
        const target = await collection(JSON.parse(bytes.toString('utf8')), input.output, (id, action) => {
          const dependency = findTool(view, id, true);
          check(dependency.source === 'builtin', 'INPUT', 'Archive requires a built-in source module');
          ids.push(id);
          const contract = actionContract(dependency.definition, action);
          for (const command of contract.commands) commands.add(command);
          for (const key of contract.environment) environment.add(key);
        });
        request = { ...input, config, output: target.output };
        const action = { ...tool.definition.actions.collect, commands: [...commands], environment: [...environment] };
        selected = { ...tool, definition: { ...tool.definition, actions: { ...tool.definition.actions, collect: action } } };
      }
      const plan = prepare(selected, args[1], request, cwd, options.timeout === undefined ? undefined : Number(options.timeout), requiredSources(view, tool, ids));
      if (configDigest !== undefined) check(plan.files.config.sha256 === configDigest, 'INPUT', 'Archive config changed during planning');
      if (options['dry-run']) {
        const { environmentDigest, ...publicPlan } = plan;
        json(publicPlan, options.pretty);
        return 0;
      }
      const result = await execute(plan, options.confirm);
      process.stdout.write(JSON.stringify(result, null, options.pretty ? 2 : undefined) + '\n');
      return result.ok ? result.exitCode : (result.exitCode || 1);
    }, () => actionContract(findTool(viewNow(), args[0], true).definition, args[1]).effect === 'read');
  }
  if (command === 'validate' && options.plan) {
    count(args, 1, Infinity);
    const state = readState(stateFile);
    const existing = registry(builtinRoot, state);
    const candidates = new Set();
    for (const directory of args) {
      const { definition: { id }, root, digest } = loadTool(path.resolve(directory));
      check(!existing.tools.has(id) && !Object.hasOwn(state.tools, id), 'CONFLICT', `Tool ID already supplied: ${id}`);
      candidates.add(id);
      state.tools[id] = { source: root, digest, enabled: false };
    }
    const view = registry(builtinRoot, state);
    healthy(view);
    const tools = [];
    function visit(id) {
      if (!candidates.delete(id)) return;
      const tool = view.tools.get(id);
      check(tool.digest === state.tools[id].digest, 'REGISTRY', `Source changed during planning: ${id}`);
      for (const dependency of tool.definition.requires) visit(dependency);
      const { root, digest, requires, dependencies, actions } = fullInfo(view, tool);
      const blocked = requires.filter(dep => existing.tools.has(dep) && existing.reason(dep));
      const effects = Object.fromEntries(actions.map(name => [name, tool.definition.actions[name].effect]));
      tools.push({ id, root, digest, requires, blocked, effects, dependencies });
    }
    for (const id of candidates) visit(id);
    json({ state: stateFile, tools }, options.pretty);
    return 0;
  }
  if (command === 'validate' && args.length) {
    count(args, 1);
    const tool = loadTool(path.resolve(args[0]));
    json({ id: tool.definition.id, digest: tool.digest, definition: tool.definition }, options.pretty);
    return 0;
  }
  const view = viewNow();
  if (command === 'doctor') {
    const selected = args.length ? [findTool(view, args[0])] : [...view.tools.values()];
    const tools = selected.map(tool => {
      const { id, enabled, available, reason, dependencies } = fullInfo(view, tool, args.slice(1));
      const missing = Object.fromEntries(Object.entries(dependencies).filter(([, items]) => items.length));
      return { id, enabled, available, reason, missing };
    });
    const initialized = fs.existsSync(stateFile);
    const diagnostics = args.length ? view.diagnostics.filter(item => item.id === args[0]) : view.diagnostics;
    const ready = initialized && !diagnostics.length && tools.every(tool =>
      (!args.length && !tool.enabled) || (tool.available && !Object.keys(tool.missing).length));
    json({ ready, initialized, state: stateFile, toolkit: readJson(path.join(projectRoot, 'package.json')).version,
      node: process.version, tools, diagnostics }, options.pretty);
    return ready ? 0 : 1;
  }
  if (command === 'list' || command === 'validate') {
    count(args, 0);
    if (command === 'validate') healthy(view);
    const tools = [...view.tools.values()].filter(tool => !options.skills || tool.definition.skill).map(tool => {
      const details = summary(view, tool);
      if (command === 'validate') return details;
      const { id, title, registered, enabled, available, reason } = details;
      return { id, title, registered, enabled, available, reason,
        ...(options.skills ? { entries: tool.definition.entries ?? {} } : {}) };
    });
    const data = { initialized: fs.existsSync(stateFile), state: stateFile, tools, diagnostics: view.diagnostics };
    if (command === 'list' && !options.json) process.stdout.write(listText(data)); else json(data, options.pretty);
    return view.diagnostics.length ? 1 : 0;
  }
  if (command === 'info') count(args, 1, Infinity);
  else count(args, command === 'resource' ? 2 : 1, command === 'resources' ? 1 : 2);
  const tool = findTool(view, args[0], command !== 'info');
  if (command === 'info') {
    check(!(options.full && args.length > 1), 'USAGE', '--full cannot be combined with action selection');
    const data = options.full ? fullInfo(view, tool)
      : args.length > 1 ? actionInfo(view, tool, args.slice(1)) : indexInfo(view, tool);
    if (options.json) json(data, options.pretty); else process.stdout.write(infoText(data, options.full));
  } else if (command === 'skill') {
    const data = skillContent(tool, stateFile, args[1]);
    if (options.json) json(data, options.pretty); else process.stdout.write(data.content + '\n');
  } else if (command === 'resources') json(tool.definition.resources, options.pretty);
  else if (command === 'resource') {
    let relative = args[1];
    if (!tool.definition.resources.includes(relative) && tool.definition.skill) relative = path.posix.join(path.posix.dirname(tool.definition.skill), relative);
    // Do not normalize a caller's traversal into an otherwise valid resource.
    check(!args[1].split(/[\\/]/).some(part => part === '..' || part === '.') && !path.isAbsolute(args[1]), 'PATH', 'Resource traversal is not allowed');
    check(tool.definition.resources.includes(relative), 'RESOURCE', 'Resource is not declared');
    const data = fs.readFileSync(inside(tool.root, relative));
    if (options.json) json({ path: relative, encoding: isUtf8(data) ? 'utf8' : 'base64', content: data.toString(isUtf8(data) ? 'utf8' : 'base64') }, options.pretty);
    else { check(isUtf8(data), 'RESOURCE', 'Binary resource requires --json'); process.stdout.write(data); }
  }
  return 0;
}
