// Shared built-in archive contract. No network, model calls or credential discovery.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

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
export function readConfig() {
  const { values } = parseArgs({ options: { config: { type: 'string' }, output: { type: 'string' } }, strict: true });
  if (!values.config || !values.output) throw new Error('Both --config and --output are required');
  const config = JSON.parse(fs.readFileSync(values.config, 'utf8'));
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid config');
  return { config, output: values.output };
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
  const result = { schema_version: 1, kind: 'activity', activity_id: digest(identity),
    source, source_instance_id: instance, entity_type: entityType, entity_id: String(entityId),
    ...fields };
  return { ...result, revision: digest(result) };
}
export function outputArchive(output, source, instance, scope, limits) {
  // Explicit private destination, never in the toolkit checkout. Do not overwrite or follow a target symlink.
  const root = fs.realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
  const parent = fs.realpathSync(path.dirname(path.resolve(output)));
  const target = path.join(parent, path.basename(output));
  const relative = path.relative(root, target);
  if (relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))) throw new Error('Output must be outside toolkit checkout');
  const fd = fs.openSync(target, 'wx', 0o600);
  let count = 0, duplicates = 0;
  const seen = new Set(), errors = [];
  const emit = obj => fs.writeFileSync(fd, JSON.stringify(obj) + '\n', 'utf8');
  return {
    add(row) {
      const key = row.activity_id + ':' + row.revision;
      if (seen.has(key)) { duplicates++; return; }
      seen.add(key); emit(row); count++;
    },
    fail(code, locator = null) { errors.push({ code, locator }); },
    close() {
      const manifest = { schema_version: 1, kind: 'manifest', source, source_instance_id: instance,
        scope, complete: errors.length === 0, records: count, exact_duplicates: duplicates,
        errors, limitations: limits, credential_filter: 'heuristic-not-a-disclosure-approval' };
      try { emit(manifest); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      return { ...manifest, output: target };
    }
  };
}
export function finish(archive) {
  const result = archive.close();
  // No raw work text on stdout, including on partial failure.
  console.log(JSON.stringify(result));
  if (!result.complete) process.exitCode = 1;
}
export async function main(run) {
  try { const { config, output } = readConfig(); await run(config, output); }
  catch { console.log(JSON.stringify({ complete: false, error: 'invalid-config-or-archive-failure' })); process.exitCode = 1; }
}
