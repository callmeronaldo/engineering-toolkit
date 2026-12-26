import fs from 'node:fs';
import path from 'node:path';
import { check, keys, object, readJson, inside, treeDigest, executable } from './files.mjs';
import { builtinRenames, cppMergedIds, redmineMergedIds, groupedIds, externalizedIds, externalGuideNotice } from './names.mjs';

const idPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const reserved = new Set(['help', 'init', 'list', 'info', 'skill', 'resources', 'resource', 'run', 'validate', 'add', 'enable', 'disable', 'remove', 'migrate-names']);
const stringList = value => Array.isArray(value) && value.every(item => typeof item === 'string' && item.length > 0) && new Set(value).size === value.length;
export function loadTool(directory) {
  check(fs.lstatSync(directory).isDirectory(), 'PATH', 'Tool root must be a regular directory, not a symlink');
  const root = fs.realpathSync(directory);
  const definition = readJson(inside(root, 'tool.json'));
  keys(definition, ['version', 'id', 'title', 'description', 'skill', 'entries', 'resources', 'requires', 'manualOnly', 'actions'], 'tool');
  const { id } = definition;
  check(definition.version === 1 && typeof id === 'string' && idPattern.test(id) && id.length <= 64 && !reserved.has(id), 'INVALID', 'Invalid tool version or ID');
  if (definition.title !== undefined) check(typeof definition.title === 'string' && definition.title.trim().length > 0 && definition.title.length <= 80 && !/[\r\n\0]/.test(definition.title), 'INVALID', `${id}: title must be a nonempty single line (<= 80 characters)`);
  check(typeof definition.description === 'string' && definition.description.trim(), 'INVALID', `${id}: description is required`);
  check(typeof definition.manualOnly === 'boolean', 'INVALID', `${id}: manualOnly must be explicit`);
  for (const field of ['resources', 'requires']) check(stringList(definition[field]), 'INVALID', `${id}: ${field} must be a unique string array`);
  for (const dep of definition.requires) check(idPattern.test(dep) && dep !== id, 'INVALID', `${id}: invalid dependency ${dep}`);
  for (const resource of definition.resources) inside(root, resource);
  if (definition.skill !== null) check(typeof definition.skill === 'string' && definition.resources.includes(definition.skill), 'INVALID', `${id}: skill must be a declared resource or null`);
  if (definition.entries !== undefined) {
    check(object(definition.entries) && definition.skill, 'INVALID', `${id}: entries require a Skill`);
    for (const [name, entry] of Object.entries(definition.entries)) {
      check(idPattern.test(name) && name.length <= 64, 'INVALID', `${id}: invalid entry ID`);
      keys(entry, ['title', 'resource'], `${id}.${name}`);
      check(typeof entry.title === 'string' && entry.title.trim() && entry.title.length <= 80 && !/[\r\n\0]/.test(entry.title), 'INVALID', `${id}.${name}: invalid title`);
      check(typeof entry.resource === 'string' && entry.resource.endsWith('.md') && definition.resources.includes(entry.resource), 'INVALID', `${id}.${name}: entry must be a declared Markdown resource`);
    }
  }
  check(object(definition.actions), 'INVALID', `${id}: actions must be an object`);
  check(definition.resources.length > 0 || Object.keys(definition.actions).length > 0, 'INVALID', `${id}: declare at least one resource or action`);
  const contracts = [];
  const aliases = new Set(Object.keys(definition.actions));
  for (const [name, action] of Object.entries(definition.actions)) {
    check(idPattern.test(name), 'INVALID', `${id}: invalid action name`);
    check(object(action), 'INVALID', `${id}.${name}: invalid action`);
    if (!Object.hasOwn(action, 'variants')) {
      contracts.push([name, action]);
      continue;
    }
    const { variants, ...base } = action;
    check(object(variants) && Object.keys(variants).length > 0, 'INVALID', `${id}.${name}: expected resource variants`);
    contracts.push([name, base]);
    for (const [resource, variant] of Object.entries(variants)) {
      check(idPattern.test(resource), 'INVALID', `${id}.${name}: invalid resource`);
      keys(variant, ['legacy', 'args', 'parameters', 'output', 'timeoutMs', 'effect', 'environment', 'exitCodes'], `${name}.${resource}`);
      check(variant.effect === undefined || (base.effect === 'remote-write' && variant.effect === 'local-write'),
        'INVALID', `${name}.${resource}: invalid effect override`);
      check(object(variant.parameters) && !Object.hasOwn(variant.parameters, 'resource') && Array.isArray(variant.args),
        'INVALID', `${name}.${resource}: expected args and parameters without reserved resource key`);
      if (variant.legacy !== undefined) {
        check(typeof variant.legacy === 'string' && idPattern.test(variant.legacy) && !aliases.has(variant.legacy), 'INVALID', 'Invalid or duplicate legacy action');
        aliases.add(variant.legacy);
      }
      contracts.push([`${name}.${resource}`, variantContract(action, variant)]);
    }
  }
  for (const [name, action] of contracts) {
    keys(action, ['description', 'program', 'script', 'args', 'parameters', 'effect', 'output', 'exitCodes', 'commands', 'environment', 'timeoutMs'], `${id}.${name}`);
    check(typeof action.description === 'string' && action.description.trim(), 'INVALID', `${id}.${name}: description required`);
    check(typeof action.program === 'string' && /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(action.program), 'INVALID', 'program must be a PATH executable name');
    if (action.script !== undefined && !definition.resources.includes(action.script)) inside(root, action.script);
    check(Array.isArray(action.args) && action.args.every(arg => typeof arg === 'string' && !arg.includes('\0')), 'INVALID', 'args must be literal strings');
    check(['read', 'private-read', 'local-write', 'remote-write', 'execute'].includes(action.effect), 'INVALID', 'Invalid action effect');
    check(['text', 'json'].includes(action.output), 'INVALID', 'Invalid output format');
    check(Number.isInteger(action.timeoutMs) && action.timeoutMs >= 10 && action.timeoutMs <= 86400000, 'INVALID', 'Invalid timeoutMs');
    check(stringList(action.commands) && action.commands.every(cmd => /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(cmd)), 'INVALID', 'Invalid commands');
    check(stringList(action.environment) && action.environment.every(key => /^[A-Z_][A-Z0-9_]*$/.test(key)), 'INVALID', 'Invalid environment names');
    check(object(action.exitCodes) && Object.keys(action.exitCodes).length > 0, 'INVALID', 'exitCodes required');
    for (const [code, label] of Object.entries(action.exitCodes)) check(/^(0|[1-9][0-9]*)$/.test(code) && Number(code) <= 125 && typeof label === 'string' && label.length > 0, 'INVALID', 'Invalid exit code mapping');
    check(object(action.parameters), 'INVALID', 'parameters must be an object');
    const positions = [];
    const flags = new Set();
    for (const [key, parameter] of Object.entries(action.parameters)) {
      check(/^[a-z][a-zA-Z0-9]*$/.test(key), 'INVALID', `Invalid parameter ${key}`);
      keys(parameter, ['type', 'required', 'flag', 'position', 'enum', 'min', 'max', 'file', 'format'], `parameter ${key}`);
      check(['string', 'integer', 'number', 'boolean'].includes(parameter.type) && typeof parameter.required === 'boolean', 'INVALID', `Invalid parameter ${key}`);
      check((parameter.flag !== undefined) !== (parameter.position !== undefined), 'INVALID', 'Each parameter needs either a flag or a position');
      if (parameter.flag !== undefined) {
        check(typeof parameter.flag === 'string' && /^--[a-z][a-z0-9-]*$/.test(parameter.flag) && !flags.has(parameter.flag), 'INVALID', 'Invalid or duplicate flag');
        flags.add(parameter.flag);
      }
      if (parameter.position !== undefined) {
        check(Number.isInteger(parameter.position) && parameter.position >= 0 && parameter.type !== 'boolean', 'INVALID', 'Invalid position');
        positions.push(parameter.position);
      }
      if (parameter.enum !== undefined) check(Array.isArray(parameter.enum) && parameter.enum.length > 0 && parameter.enum.every(value => typeof value === (parameter.type === 'integer' ? 'number' : parameter.type) && (parameter.type !== 'integer' || Number.isSafeInteger(value))), 'INVALID', 'Invalid enum');
      for (const field of ['min', 'max']) if (parameter[field] !== undefined) check(['number', 'integer'].includes(parameter.type) && Number.isFinite(parameter[field]), 'INVALID', `Invalid ${field}`);
      if (parameter.min !== undefined && parameter.max !== undefined) check(parameter.min <= parameter.max, 'INVALID', 'Inverted numeric range');
      if (parameter.file !== undefined) check(parameter.file === true && parameter.type === 'string', 'INVALID', 'file only supports string parameters');
      if (parameter.format !== undefined) check(parameter.format === 'https-url' && parameter.type === 'string', 'INVALID', 'Unsupported parameter format');
    }
    check(positions.sort((a, b) => a - b).every((value, index) => value === index), 'INVALID', 'Positional parameters must be contiguous and unique');
  }
  return { root, definition, digest: treeDigest(root) };
}

export function registry(builtinRoot, state) {
  const tools = new Map();
  const diagnostics = [];
  function add(directory, source, expectedId) {
    try {
      const tool = loadTool(directory);
      const id = tool.definition.id;
      check(id === expectedId, 'INVALID', `Directory/registration ID differs from manifest: ${expectedId}`);
      check(!tools.has(id), 'CONFLICT', `Duplicate tool ID: ${id}`);
      tools.set(id, { ...tool, source, registration: Object.hasOwn(state.tools, id) ? state.tools[id] : undefined });
    } catch (error) {
      diagnostics.push({ id: expectedId, code: error.code ?? 'INVALID', message: error.message });
    }
  }
  for (const entry of fs.readdirSync(builtinRoot, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.')) continue;
    if (!entry.isDirectory()) {
      diagnostics.push({ id: entry.name, code: 'PATH', message: 'Built-in tools must be regular directories' });
      continue;
    }
    add(path.join(builtinRoot, entry.name), 'builtin', entry.name);
  }
  for (const [id, entry] of Object.entries(state.tools)) {
    if (entry.source !== 'builtin') {
      if (tools.has(id)) diagnostics.push({ id, code: 'CONFLICT', message: 'External tool shadows a built-in' });
      else add(entry.source, entry.source, id);
    } else if (!tools.has(id) && !diagnostics.some(item => item.id === id)) {
      if (externalizedIds.includes(id)) {
        diagnostics.push({ id, code: 'MISSING', message: externalGuideNotice(id) });
        continue;
      }
      const previous = builtinRenames[id] ?? id;
      const target = cppMergedIds.includes(previous) ? 'code' : redmineMergedIds.includes(previous) ? 'redmine'
        : Object.entries(groupedIds).find(([, ids]) => ids.includes(previous))?.[0];
      diagnostics.push({ id, code: 'MISSING', message: target
        ? `Built-in merged into ${target}; run toolkit migrate-names --yes, then review and explicitly enable it`
        : previous !== id
        ? `Built-in renamed to ${previous}; run toolkit migrate-names --yes with this state file`
        : 'Registered built-in tool is missing' });
    }
  }
  const problems = new Map();
  function visit(id, chain = []) {
    if (problems.has(id)) return problems.get(id);
    if (chain.includes(id)) return `Dependency cycle: ${[...chain, id].join(' -> ')}`;
    const tool = tools.get(id);
    if (!tool) return `Missing dependency: ${id}`;
    for (const dep of tool.definition.requires) {
      const problem = visit(dep, [...chain, id]);
      if (problem) { problems.set(id, problem); return problem; }
    }
    problems.set(id, null);
    return null;
  }
  for (const id of tools.keys()) {
    const problem = visit(id);
    if (problem) diagnostics.push({ id, code: 'DEPENDENCY', message: problem });
  }
  const availability = new Map();
  function reason(id, seen = new Set()) {
    if (!availability.has(id)) availability.set(id, unavailableReason(id, seen));
    return availability.get(id);
  }
  function unavailableReason(id, seen) {
    const diagnostic = diagnostics.find(item => item.id === id);
    if (diagnostic) return diagnostic.message;
    const tool = tools.get(id);
    if (!tool) return 'Tool is missing';
    const registration = tool.registration;
    if (!registration) return 'Not registered (new or removed)';
    if (registration.source !== tool.source) return 'Registered source does not match';
    if (!registration.enabled) return 'Disabled';
    if (state.version === 1 && id === 'development' && registration.source === 'builtin') return 'Review the merged development module; run toolkit migrate-names --yes';
    if (registration.source !== 'builtin' && registration.digest !== tool.digest) return 'Source changed; inspect and explicitly re-enable with its current digest';
    if (seen.has(id)) return 'Dependency cycle';
    for (const dependency of tool.definition.requires) {
      const problem = reason(dependency, new Set([...seen, id]));
      if (problem) return `${dependency}: ${problem}`;
    }
    return null;
  }
  return { tools, diagnostics, reason };
}
export function findTool(view, id, requireEnabled = false) {
  const tool = view.tools.get(id);
  check(tool, 'NOT_FOUND', `Unknown tool: ${id}`);
  const conflicts = view.diagnostics.filter(item => item.id === id && item.code === 'CONFLICT');
  check(!conflicts.length, 'CONFLICT', `Resolve registry ID conflict before selecting ${id}`, conflicts);
  if (requireEnabled) check(!view.reason(id), 'UNAVAILABLE', `${id}: ${view.reason(id)}`);
  return tool;
}
export function requiredSources(view, tool, selected = []) {
  const sources = {};
  function visit(id) {
    if (Object.hasOwn(sources, id)) return;
    const dependency = findTool(view, id, true);
    sources[id] = { source: dependency.source, root: dependency.root, digest: dependency.digest };
    for (const nested of dependency.definition.requires) visit(nested);
  }
  for (const id of [...tool.definition.requires, ...selected]) visit(id);
  return sources;
}
function variantContract(action, variant) {
  const { variants, ...base } = action;
  const { legacy, ...contract } = variant;
  return { ...base, ...contract };
}

// Resource selection happens before validation, file hashing and confirmation, never in a subprocess.
export function actionContract(definition, name, resource) {
  const { actions } = definition;
  if (Object.hasOwn(actions, name)) {
    const action = actions[name];
    if (!action.variants || resource === undefined) return action;
    check(typeof resource === 'string' && Object.hasOwn(action.variants, resource), 'INPUT', `Unknown resource for ${name}`);
    return variantContract(action, action.variants[resource]);
  }
  for (const [verb, action] of Object.entries(actions)) {
    for (const [key, variant] of Object.entries(action.variants ?? {})) {
      if (name === variant.legacy || name === `${verb}.${key}`) return variantContract(action, variant);
    }
  }
  check(false, 'ACTION', `Unknown action ${definition.id}.${name}`);
}

export function actionDependencies(action) {
  return [action.program, ...action.commands].filter((name, index, all) => all.indexOf(name) === index && !executable(name))
    .map(name => `command:${name}`).concat(action.environment.filter(name => !process.env[name]).map(name => `environment:${name}`));
}
export function summary(view, tool) {
  return { id: tool.definition.id, title: tool.definition.title ?? tool.definition.id, description: tool.definition.description, source: tool.source,
    root: tool.root, digest: tool.digest, registered: !!tool.registration,
    enabled: tool.registration?.enabled ?? false, available: !view.reason(tool.definition.id),
    reason: view.reason(tool.definition.id), manualOnly: tool.definition.manualOnly,
    requires: tool.definition.requires,
    skill: tool.definition.skill, actions: Object.keys(tool.definition.actions) };
}
