// Shared built-in archive contract. No network, model calls or credential discovery.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export class SourceFailure extends Error {
  constructor(message) { super(message); this.name = 'SourceFailure'; }
}
export class InvalidUtf8 extends Error {}
export function booleanOption(value, name) {
  if (value !== undefined && typeof value !== 'boolean') throw new Error('Invalid ' + name);
  return value === true;
}
export async function* utf8Lines(file) {
  const stream = fs.createReadStream(file);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const decode = bytes => { try { return decoder.decode(bytes); } catch { throw new InvalidUtf8(); } };
  const split = (data, final) => {
    const lines = [];
    let start = 0;
    for (let i = 0; i < data.length; i++) {
      const byte = data[i];
      if (byte === 0x0a) { lines.push(data.subarray(start, i)); start = i + 1; }
      else if (byte === 0x0d) {
        if (!final && i + 1 === data.length) break;
        const end = i;
        if (data[i + 1] === 0x0a) i++;
        lines.push(data.subarray(start, end)); start = i + 1;
      }
    }
    return { lines, rest: data.subarray(start) };
  };
  let pending = Buffer.alloc(0);
  try {
    for await (const chunk of stream) {
      const data = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      const { lines, rest } = split(data, false);
      for (const line of lines) yield decode(line);
      pending = Buffer.from(rest);
    }
    const { lines, rest } = split(pending, true);
    for (const line of lines) yield decode(line);
    if (rest.length) yield decode(rest);
  } finally {
    stream.destroy();
  }
}

export const hash = value => crypto.createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
  return value;
}
export const digest = value => hash(JSON.stringify(canonical(value)));
export function requireIds(value, name) {
  if (!Array.isArray(value) || !value.length || value.some(x => !Number.isSafeInteger(x) || x < 1) || new Set(value).size !== value.length) throw new Error('Invalid ' + name);
  return new Set(value);
}
export function requireStrings(value, name) {
  if (!Array.isArray(value) || !value.length || value.some(x => typeof x !== 'string' || !x.trim()) || new Set(value).size !== value.length) throw new Error('Invalid ' + name);
  return new Set(value);
}
export function requireIdentity(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(value)) throw new Error('Invalid instance alias');
  return value;
}
export function readConfigFile(file) {
  if (typeof file !== 'string' || !file) throw new Error('Invalid archive config path');
  const stat = fs.statSync(file);
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new Error('Invalid archive config');
  const bytes = fs.readFileSync(file);
  if (bytes.length > 16 * 1024 * 1024 || !isUtf8(bytes)) throw new Error('Invalid archive config');
  const config = JSON.parse(bytes.toString('utf8'));
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid config');
  return config;
}
export function readConfig() {
  const { values } = parseArgs({ options: { config: { type: 'string' }, output: { type: 'string' } }, strict: true });
  if (!values.config || !values.output) throw new Error('Both --config and --output are required');
  return { config: readConfigFile(values.config), output: values.output };
}
const sensitive = /(?:密码|口令|密钥|凭据|authorization\s*[:=]|(?:password|passwd|token|secret|api[_-]?key|private[_-]?key)\s*[:=：]|\bbearer\s+\S+|-----BEGIN [^-]*PRIVATE KEY-----|https?:\/\/[^\s/@]+:[^\s/@]+@)/i;
export function textField(value, enabled, omissions, field) {
  if (typeof value !== 'string' || !value) return null;
  if (!enabled || sensitive.test(value)) {
    omissions.push(field + (enabled ? ':possible-credential' : ':text-disabled'));
    return null;
  }
  return value;
}
export function record(source, instance, entityType, entityId, fields) {
  const identity = [source, instance, entityType, String(entityId)];
  const result = { ...fields, schema_version: 1, kind: 'activity', activity_id: digest(identity),
    source, source_instance_id: instance, entity_type: entityType, entity_id: String(entityId) };
  return { ...result, revision: digest(result) };
}
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const stringList = value => Array.isArray(value) && value.every(nonempty);
const scalar = value => value === null || nonempty(value) || Number.isSafeInteger(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const activityKeys = new Set(['schema_version','kind','source','source_instance_id','entity_type','entity_id',
  'activity_id','revision','project_ref','actor_id','occurred_at','refs','payload','omissions']);
export function timeField(value, omissions = [], field = 'occurred_at') {
  if (value === null || value === undefined) return null;
  if (nonempty(value) || Number.isFinite(value)) return value;
  omissions.push(field + ':invalid');
  return undefined;
}
export function idField(value, omissions = [], field = 'actor_id') {
  if (value === null || value === undefined) return null;
  if (nonempty(value) || Number.isSafeInteger(value)) return value;
  omissions.push(field + ':invalid');
  return undefined;
}
const validSource = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,79}$/.test(value) && value !== 'index';
const validManifestSource = value => value === 'index' || validSource(value);
const nullableString = value => value === null || typeof value === 'string';
const nullableId = value => value === null || nonempty(value);

// External producers use the same collision-free, instance-scoped identity.
export function messageEntityId(conversationId, messageId) {
  if (!nonempty(conversationId) || !nonempty(messageId)) throw new Error('Invalid message identity');
  return JSON.stringify([conversationId, messageId]);
}
function offsetTimestamp(value) {
  if (value === null) return true;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)) return false;
  const day = new Date(value.slice(0,10) + 'T00:00:00Z');
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0,10) === value.slice(0,10) && Number.isFinite(Date.parse(value));
}
function validateDingTalk(row) {
  const p = row.payload;
  const keys = ['conversation_id','message_id','message_type','text','reply_to_message_id','conversation_name','mentioned_actor_ids','source_locator'];
  if (row.entity_type !== 'message' || !nonempty(p.conversation_id) || !nonempty(p.message_id) ||
      row.entity_id !== messageEntityId(p.conversation_id, p.message_id) ||
      !nullableId(row.actor_id) || !nullableId(row.project_ref) || !offsetTimestamp(row.occurred_at) ||
      !nullableString(p.message_type) || !nullableString(p.text) || !nullableId(p.reply_to_message_id) ||
      Object.keys(p).some(k => !keys.includes(k)) ||
      (Object.hasOwn(p,'conversation_name') && !nullableString(p.conversation_name)) ||
      (Object.hasOwn(p,'mentioned_actor_ids') && !stringList(p.mentioned_actor_ids)) ||
      (Object.hasOwn(p,'source_locator') && !nullableString(p.source_locator))) throw new Error('Invalid DingTalk message contract');
  if (p.reply_to_message_id !== null &&
      !row.refs.includes('dingtalk:message:' + messageEntityId(p.conversation_id,p.reply_to_message_id))) throw new Error('Missing DingTalk reply reference');
}
export function validateActivity(row) {
  if (!object(row) || row.kind !== 'activity' || row.schema_version !== 1 ||
      Object.keys(row).some(key => !activityKeys.has(key)) ||
      !validSource(row.source) || !nonempty(row.entity_type) || !nonempty(row.entity_id) ||
      !scalar(row.project_ref) || !scalar(row.actor_id) ||
      !(row.occurred_at === null || nonempty(row.occurred_at) || Number.isFinite(row.occurred_at)) ||
      !stringList(row.refs) || !stringList(row.omissions) || !object(row.payload)) throw new Error('Invalid activity fields');
  requireIdentity(row.source_instance_id);
  const { revision, ...body } = row;
  if (digest(body) !== revision || digest([row.source,row.source_instance_id,row.entity_type,row.entity_id]) !== row.activity_id) throw new Error('Invalid activity checksum');
  if (row.source === 'dingtalk') validateDingTalk(row);
}
export function validateManifest(manifest, stats) {
  if (!object(manifest) || manifest.kind !== 'manifest' || manifest.schema_version !== 1 ||
      !validManifestSource(manifest.source) || !object(manifest.scope) ||
      !count(manifest.records) || manifest.records !== stats.records || !count(manifest.exact_duplicates) ||
      typeof manifest.complete !== 'boolean' || !Array.isArray(manifest.errors) ||
      manifest.errors.some(e => !object(e) || !nonempty(e.code)) ||
      manifest.complete !== (manifest.errors.length === 0) ||
      !stringList(manifest.limitations) || !nonempty(manifest.credential_filter)) throw new Error('Invalid source manifest');
  requireIdentity(manifest.source_instance_id);
  if (manifest.source !== 'index' && (stats.identities.size > 1 || (stats.identities.size === 1 &&
      !stats.identities.has(JSON.stringify([manifest.source, manifest.source_instance_id]))))) throw new Error('Source identity mismatch');
  if (manifest.source === 'dingtalk') {
    const allowed = requireStrings(manifest.scope.conversationIds, 'conversationIds');
    if ([...stats.conversations].some(id => !allowed.has(id))) throw new Error('DingTalk conversation outside manifest scope');
  }
  return manifest;
}
export function destination(output) {
  // Explicit private destination, never in the toolkit checkout. Do not overwrite or follow a target symlink.
  if (typeof output !== 'string' || !path.isAbsolute(output)) throw new Error('Absolute output path required');
  const root = fs.realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
  const parent = fs.realpathSync(path.dirname(path.resolve(output)));
  const target = path.join(parent, path.basename(output));
  const relative = path.relative(root, target);
  if (relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) throw new Error('Output must be outside toolkit checkout');
  return target;
}
export function outputArchive(output, source, instance, scope, limits) {
  const target = destination(output);
  const fd = fs.openSync(target, 'wx', 0o600);
  let count = 0, duplicates = 0, closed = false;
  const seen = new Set(), errors = [];
  let failure;
  const emit = obj => {
    if (failure) throw failure;
    try { fs.writeFileSync(fd, JSON.stringify(obj) + '\n', 'utf8'); }
    catch (error) { failure = error; throw error; }
  };
  return {
    add(row) {
      validateActivity(row);
      if (source !== 'index' && (row.source !== source || row.source_instance_id !== instance)) throw new Error('Activity source identity mismatch');
      const key = row.activity_id + ':' + row.revision;
      if (seen.has(key)) { duplicates++; return false; }
      emit(row); seen.add(key); count++;
      return true;
    },
    fail(code, locator = null) {
      if (failure) throw failure;
      if (!nonempty(code)) throw new Error('Invalid failure code');
      errors.push({ code, locator });
    },
    abort() { if (!closed) { closed = true; fs.closeSync(fd); } },
    close() {
      if (closed) throw new Error('Archive already closed');
      const manifest = { schema_version: 1, kind: 'manifest', source, source_instance_id: instance,
        scope, complete: errors.length === 0, records: count, exact_duplicates: duplicates,
        errors, limitations: limits, credential_filter: 'heuristic-not-a-disclosure-approval' };
      try { emit(manifest); fs.fsyncSync(fd); } finally { closed = true; fs.closeSync(fd); }
      return { ...manifest, output: target };
    }
  };
}
export async function collect(source, output) {
  const archive = outputArchive(output, source.source, source.instance, source.scope, source.limitations);
  try {
    await source.collect({ add: row => archive.add(row), fail: (code, locator) => archive.fail(code, locator) });
  } catch (error) {
    archive.abort();
    throw error;
  }
  return archive.close();
}
export function report(result) {
  // No raw work text on stdout, including on partial failure.
  const { scope, errors, limitations, ...summary } = result;
  console.log(JSON.stringify({ ...summary, error_count: errors.length, limitation_count: limitations.length }));
  if (!result.complete) process.exitCode = 2;
}
export function finish(archive) { report(archive.close()); }
export function reportFailure(error) {
  console.log(JSON.stringify({ complete: false, error: 'invalid-config-or-archive-failure' }));
  // The cause goes to stderr only; validation messages name fields and paths, never record content.
  console.error(JSON.stringify({ error: 'invalid-config-or-archive-failure', reason: error?.message ?? String(error) }));
  process.exitCode = 1;
}
export async function main(run) {
  try { const { config, output } = readConfig(); await run(config, output); }
  catch (error) { reportFailure(error); }
}
