import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { requireStrings, requireIdentity, digest, outputArchive, validateActivity, validateManifest } from './activity-archive.mjs';
import { keys } from './files.mjs';

class InvalidUtf8 extends Error {}

export function filePath(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error('absolute path required');
  const resolved = fs.realpathSync(value);
  if (resolved !== path.resolve(value) || !fs.statSync(resolved).isFile()) throw new Error('linked or nonregular source');
  return resolved;
}
async function* lines(file) {
  const stream = fs.createReadStream(file);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  try {
    for await (const chunk of stream) {
      let text;
      try { text = decoder.decode(chunk, { stream: true }); }
      catch { throw new InvalidUtf8(); }
      pending += text;
      let index;
      while ((index = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, index);
        pending = pending.slice(index + 1);
        yield line.endsWith('\r') ? line.slice(0, -1) : line;
      }
    }
    let final;
    try { final = decoder.decode(); }
    catch { throw new InvalidUtf8(); }
    pending += final;
    if (pending.length) yield pending.endsWith('\r') ? pending.slice(0, -1) : pending;
  } finally {
    stream.destroy();
  }
}
// Accept normalized source archives only. The external producer owns source-specific collection.
export async function index(cfg, output) {
  keys(cfg, ['instance', 'archives'], 'index config');
  const instance = requireIdentity(cfg.instance);
  const inputs = [...requireStrings(cfg.archives, 'archives')].map(filePath);
  const sourceCoverage = [], groups = new Map(), totals = [];
  const scope = { archives: inputs.length, sources: sourceCoverage, groups: totals };
  const archive = outputArchive(output, 'index', instance, scope,
    ['exact-id-and-revision-deduplication-only', 'different-revisions-retained', 'semantic-classification-not-performed',
      'source-completeness-is-reported-not-independently-proven', 'invalid-source-archives-excluded']);
  let staging;
  try {
    // Stage one archive at a time to keep memory bounded by IDs and scope, not message bodies.
    // A rejected source cannot contaminate the merged output.
    staging = fs.mkdtempSync(path.join(path.dirname(path.resolve(output)), '.history-index-'));
    for (const file of inputs) {
      const locator = digest(file), staged = path.join(staging, 'source.jsonl');
      let manifest, fd, count = 0, lineNo = 0, invalid = false;
      const identities = new Set(), conversations = new Set(), seen = new Set();
      const sourceHash = createHash('sha256');
      try {
        fd = fs.openSync(staged, 'wx', 0o600);
        const iterator = lines(file)[Symbol.asyncIterator]();
        try {
          while (true) {
            let step;
            try { step = await iterator.next(); }
            catch (error) {
              if (error instanceof InvalidUtf8) archive.fail('source-archive-invalid', { input_ref: locator, line: lineNo + 1 });
              else archive.fail('source-archive-unavailable', locator);
              invalid = true;
              break;
            }
            if (step.done) break;
            const line = step.value;
            lineNo++;
            sourceHash.update(line + '\n', 'utf8');
            if (!line.trim()) continue;
            let row, isManifest = false;
            try {
              if (manifest) throw new Error('Record after manifest');
              row = JSON.parse(line);
              if (row?.kind === 'manifest') { manifest = row; isManifest = true; }
              else {
                validateActivity(row);
                const key = row.activity_id + ':' + row.revision;
                if (seen.has(key)) throw new Error('Duplicate revision within source archive');
                seen.add(key);
                identities.add(JSON.stringify([row.source, row.source_instance_id]));
                if (row.source === 'dingtalk') conversations.add(row.payload.conversation_id);
              }
            } catch {
              archive.fail('source-archive-invalid', { input_ref: locator, line: lineNo });
              invalid = true;
              break;
            }
            if (isManifest) continue;
            fs.writeFileSync(fd, JSON.stringify(row) + '\n', 'utf8');
            count++;
          }
        } finally {
          await iterator.return?.();
        }
        if (invalid) continue;
        try { validateManifest(manifest, { records: count, identities, conversations }); }
        catch { archive.fail('source-archive-invalid', { input_ref: locator, line: lineNo }); invalid = true; }
        if (invalid) continue;
        const current = fd; fd = undefined;
        fs.closeSync(current);
        sourceCoverage.push({ input_ref: locator, normalized_input_sha256: sourceHash.digest('hex'),
          source: manifest.source, source_instance_id: manifest.source_instance_id,
          scope: manifest.scope, records: count, complete: manifest.complete, limitations: manifest.limitations,
          errors: manifest.errors, exact_duplicates: manifest.exact_duplicates });
        if (!manifest.complete) archive.fail('incomplete-source-archive', locator);
        for await (const line of lines(staged)) {
          if (!line.trim()) continue;
          const row = JSON.parse(line);
          if (!archive.add(row)) continue;
          const dimensions = [row.source, row.source_instance_id, row.project_ref, row.entity_type];
          const key = JSON.stringify(dimensions);
          let group = groups.get(key);
          if (!group) {
            group = { source: row.source, instance: row.source_instance_id, project: row.project_ref, type: row.entity_type, records: 0 };
            groups.set(key, group);
            totals.push(group);
          }
          group.records++;
        }
      } finally {
        try {
          if (fd !== undefined) { const current = fd; fd = undefined; fs.closeSync(current); }
        } finally {
          fs.rmSync(staged, { force: true });
        }
      }
    }
    totals.sort((a, b) => JSON.stringify([a.source,a.instance,a.project,a.type]).localeCompare(JSON.stringify([b.source,b.instance,b.project,b.type])));
    return archive.close();
  } catch (error) {
    archive.abort();
    throw error;
  } finally {
    if (staging) fs.rmSync(staging, { recursive: true, force: true });
  }
}
