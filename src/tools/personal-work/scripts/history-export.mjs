import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import { requireStrings, requireIdentity, digest, outputArchive, finish, main, validateActivity, validateManifest, collect, report, destination } from '../../../core/activity-archive.mjs';

import { source } from '../source.mjs';

const mode = process.argv.splice(2, 1)[0];
const inside = (root, file) => { const r = path.relative(root, file); return r === '' || (!r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r)); };
function filePath(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error('absolute path required');
  const resolved = fs.realpathSync(value);
  if (resolved !== path.resolve(value) || !fs.statSync(resolved).isFile()) throw new Error('linked or nonregular source');
  return resolved;
}
async function* lines(file) {
  const stream = fs.createReadStream(file, { encoding: 'utf8' });
  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  try { for await (const line of reader) yield line; }
  finally { reader.close(); stream.destroy(); }
}
async function pi(cfg, output) {
  const selected = source(cfg);
  if (selected.scope.roots.some(root => inside(root, destination(output)))) throw new Error('output cannot be inside session root');
  report(await collect(selected, output));
}

// Accept normalized source archives only. The external producer owns source-specific collection.
async function index(cfg, output) {
  const instance = requireIdentity(cfg.instance);
  const inputs = [...requireStrings(cfg.archives, 'archives')].map(filePath);
  const sourceCoverage = [];
  const archive = outputArchive(output, 'index', instance, { archives: inputs.length, sources: sourceCoverage },
    ['exact-id-and-revision-deduplication-only', 'different-revisions-retained', 'semantic-classification-not-performed',
      'source-completeness-is-reported-not-independently-proven', 'invalid-source-archives-excluded']);
  let staging;
  try {
    // Stage one archive at a time to keep memory bounded by IDs and scope, not message bodies.
    // A rejected source cannot contaminate the merged output.
    staging = fs.mkdtempSync(path.join(path.dirname(path.resolve(output)), '.history-index-'));
    for (const file of inputs) {
      const locator = digest(file), staged = path.join(staging, 'source.jsonl');
      let manifest, fd, count = 0, lineNo = 0;
      const identities = new Set(), conversations = new Set(), seen = new Set();
      const sourceHash = createHash('sha256');
      try {
        fd = fs.openSync(staged, 'wx', 0o600);
        for await (const line of lines(file)) {
          lineNo++;
          sourceHash.update(line + '\n', 'utf8');
          if (!line.trim()) continue;
          if (manifest) throw new Error('Record after manifest');
          const row = JSON.parse(line);
          if (row?.kind === 'manifest') { manifest = row; continue; }
          validateActivity(row);
          const key = row.activity_id + ':' + row.revision;
          if (seen.has(key)) throw new Error('Duplicate revision within source archive');
          seen.add(key);
          identities.add(JSON.stringify([row.source,row.source_instance_id]));
          if (row.source === 'dingtalk') conversations.add(row.payload.conversation_id);
          fs.writeFileSync(fd, JSON.stringify(row) + '\n', 'utf8');
          count++;
        }
        validateManifest(manifest, { records: count, identities, conversations });
        fs.closeSync(fd); fd = undefined;
        sourceCoverage.push({ input_ref: locator, normalized_input_sha256: sourceHash.digest('hex'),
          source: manifest.source, source_instance_id: manifest.source_instance_id,
          scope: manifest.scope, records: count, complete: manifest.complete, limitations: manifest.limitations,
          errors: manifest.errors, exact_duplicates: manifest.exact_duplicates });
        if (!manifest.complete) archive.fail('incomplete-source-archive', locator);
        for await (const line of lines(staged)) {
          if (line.trim()) archive.add(JSON.parse(line));
        }
      } catch {
        archive.fail('source-archive-invalid', { input_ref: locator, line: lineNo });
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
        fs.rmSync(staged, { force: true });
      }
    }
  } catch {
    archive.fail('index-staging-failed');
  } finally {
    if (staging) fs.rmSync(staging, { recursive: true, force: true });
  }
  finish(archive);
}
await main(async (cfg, output) => {
  if (mode === 'pi') return pi(cfg, output);
  if (mode === 'index') return index(cfg, output);
  throw new Error('invalid mode');
});
